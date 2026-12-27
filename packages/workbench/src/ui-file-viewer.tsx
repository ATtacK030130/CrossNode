import { useWordWrap } from './ui-word-wrap.tsx';
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t, useLocale } from './lib-i18n.ts';
import { read, toApiError, type ApiError, type Data } from './lib-api.ts';
import { buildHighlightLineStates, highlightLinesWindow, type Token } from './lib-highlight.ts';
import {
  buildLineOffsets,
  DEFAULT_LINE_HEIGHT,
  shouldVirtualizeCode,
  visibleLineWindow,
} from './lib-code-virtual.ts';
import { fileName, lineSuffix, resolveFrom, truncatePreviewText, type FileRef } from './lib-file-refs.ts';
import { hasOpenModal } from './lib-composer-keys.ts';
import { copyText, ReplyActionsContext, type ReplyActions } from './ui-file-refs.tsx';
import { ReplyImageContext, type ReplyImageContextValue } from './ui-reply-image.tsx';
import { useContextMenuState, type ContextMenuSpec } from './ui-context-menu.tsx';
import { copyPathItem, fileMenu, menuIcon, revealLabel } from './ui-menu-items.tsx';
import { Markdown } from './ui-markdown.tsx';
import { Button, ErrorNote } from './ui-kit.tsx';
import { Icon } from './ui-icons.tsx';
import { FileTypeIcon } from './ui-file-icons.tsx';
import { Tip } from './ui-tip.tsx';
import { StepImageViewer } from './ui-step-image-viewer.tsx';
import './styles-file-viewer.css';

const LazyPdfViewer = lazy(() =>
  import('./ui-pdf-viewer.tsx').then((mod) => ({ default: mod.PdfViewer })),
);

type Preview = Data<'files.preview'>;
type DirectoryEntry = Data<'files.list'>['entries'][number];
const MARKDOWN = /\.(md|mdx|markdown)$/i;
const SVG_FILE = /\.svg$/i;
const STREAMABLE_IMAGE = /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg)$/i;
const DEFAULT_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
const SVG_FIXED_LENGTH = /^\s*(?:\d+(?:\.\d+)?|\.\d+)\s*(?:px|pt|pc|cm|mm|in)?\s*$/i;
const SVG_WIDTH_ATTR = /(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>/`]+))/i;
const SVG_HEIGHT_ATTR = /(?:^|\s)height\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>/`]+))/i;

function isPositiveFixedSvgLength(match: RegExpExecArray | null): boolean {
  const raw = match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
  if (!raw || !SVG_FIXED_LENGTH.test(raw)) return false;
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) && num > 0;
}

/**
 * Returns true only when the root `<svg>` declares explicit positive fixed
 * `width` and `height` lengths (unitless or absolute CSS units, never `%` or
 * relative units). Fluid / `viewBox`-only SVGs return false so WKWebView gets
 * explicit container sizing instead of collapsing to 0x0.
 */
export function svgHasExplicitFixedSize(source: string): boolean {
  let cursor = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    if (source.startsWith('<!--', cursor)) {
      const end = source.indexOf('-->', cursor + 4);
      if (end < 0) return false;
      cursor = end + 3;
      continue;
    }
    if (source.startsWith('<?', cursor)) {
      const end = source.indexOf('?>', cursor + 2);
      if (end < 0) return false;
      cursor = end + 2;
      continue;
    }
    if (source.startsWith('<!', cursor)) {
      const end = source.indexOf('>', cursor + 2);
      if (end < 0) return false;
      cursor = end + 1;
      continue;
    }
    break;
  }
  const match = /^<svg(?=\s|\/?>)((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(source.slice(cursor));
  if (!match) return false;
  const attrs = match[1] ?? '';
  return (
    isPositiveFixedSvgLength(SVG_WIDTH_ATTR.exec(attrs)) &&
    isPositiveFixedSvgLength(SVG_HEIGHT_ATTR.exec(attrs))
  );
}

function projectMediaUrl(
  projectId: string,
  filePath: string,
  workspaceId?: string | null,
  external?: boolean,
) {
  const params = new URLSearchParams({ project_id: projectId, path: filePath });
  if (workspaceId) params.set('workspace_id', workspaceId);
  if (external) params.set('external', '1');
  return `/api/v1/project-media?${params.toString()}`;
}
// Rendered Markdown mounts rich DOM trees; oversized Markdown previews slice leading text
// while Source view uses virtualized CodeView to display the entire file up to 10 MiB.
const MARKDOWN_PREVIEW_MAX_LINES = 4_000;
const MARKDOWN_PREVIEW_MAX_CHARS = 512 * 1024;

function size(bytes: number) {
  return bytes < 1024 ? bytes + ' B' : bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KB'
    : (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function limitSize(bytes: number) {
  return bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0
    ? `${bytes / (1024 * 1024)} MB`
    : size(bytes);
}

function isAbsoluteDisplayPath(value: string) {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/');
}

export function fullDisplayPath(root: string | undefined, relative: string, suffix = '') {
  if (!root || isAbsoluteDisplayPath(relative)) return (relative || '/') + suffix;
  const sep = root.includes('\\') && !root.startsWith('/') ? '\\' : '/';
  const base = root.replace(/[\\/]+$/, '') || sep;
  if (!relative) return base + suffix;
  return base + sep + relative.replaceAll('/', sep) + suffix;
}

/** A folder can only be copied: the file actions do not take directories. */
const folderMenu = (path: string): ContextMenuSpec => ({
  label: t('文件夹', 'Folder'),
  header: { title: t('文件夹', 'Folder'), preview: fileName(path) },
  groups: [[copyPathItem(path)]],
});

const inContextMenu = (target: EventTarget | null) => target instanceof Element && !!target.closest('.context-menu-layer');

function BreadcrumbTreePopover({
  projectId,
  workspaceId,
  rootDir,
  currentPath,
  anchorRect,
  triggerEl,
  actions,
  onOpenFile,
  onClose,
}: {
  projectId: string;
  workspaceId?: string | null;
  rootDir: string;
  currentPath: string;
  anchorRect: DOMRect;
  triggerEl: HTMLElement | null;
  actions: ReplyActions;
  onOpenFile: (ref: FileRef) => void;
  onClose: () => void;
}) {
  useLocale();
  const menu = useContextMenuState();
  const [entriesByDir, setEntriesByDir] = useState<Record<string, DirectoryEntry[]>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [errorByDir, setErrorByDir] = useState<Record<string, ApiError | null>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const popoverRef = useRef<HTMLDivElement>(null);
  const loadedRef = useRef(new Set<string>());
  const genRef = useRef(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const fetchDir = useCallback(async (targetDir: string, gen: number) => {
    if (loadedRef.current.has(targetDir)) return;
    loadedRef.current.add(targetDir);
    setLoadingDirs((prev) => ({ ...prev, [targetDir]: true }));
    setErrorByDir((prev) => ({ ...prev, [targetDir]: null }));
    try {
      const result = await read('files.list', {
        project_id: projectId,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        path: targetDir,
      });
      if (genRef.current !== gen) return;
      setEntriesByDir((prev) => ({ ...prev, [targetDir]: result.entries }));
    } catch (failure) {
      if (genRef.current !== gen) return;
      loadedRef.current.delete(targetDir);
      setErrorByDir((prev) => ({ ...prev, [targetDir]: toApiError(failure) }));
    } finally {
      if (genRef.current === gen) setLoadingDirs((prev) => ({ ...prev, [targetDir]: false }));
    }
  }, [projectId, workspaceId]);

  const bumpGen = useCallback(() => {
    genRef.current += 1;
  }, []);

  useEffect(() => {
    const gen = ++genRef.current;
    setEntriesByDir({});
    setLoadingDirs({});
    setErrorByDir({});
    setExpanded({});
    loadedRef.current.clear();
    void fetchDir(rootDir, gen);
    return () => bumpGen();
  }, [rootDir, fetchDir, bumpGen]);

  useEffect(() => {
    // A row's context menu sits outside the popover: using or dismissing it leaves the tree open.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || inContextMenu(event.target) || hasOpenModal()) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
      triggerEl?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const node = event.target as Node | null;
      if (!node) return;
      if (popoverRef.current?.contains(node) || triggerEl?.contains(node) || inContextMenu(node)) return;
      onCloseRef.current();
    };
    const onResize = () => onCloseRef.current();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [triggerEl]);

  const toggleDir = (dirPath: string) => {
    const nextOpen = !expanded[dirPath];
    setExpanded((prev) => ({ ...prev, [dirPath]: nextOpen }));
    if (nextOpen) void fetchDir(dirPath, genRef.current);
  };

  const openEntry = (path: string) => {
    onOpenFile({ path });
    onClose();
  };
  const entryMenu = (path: string) => fileMenu({ path }, {
    ...actions,
    // Attaching moves on to the message box, so the tree gets out of its way.
    ...(actions.attach ? { attach: (ref: FileRef) => { onClose(); actions.attach!(ref); } } : {}),
  }, { open: () => openEntry(path) });

  const renderEntries = (dir: string, depth: number): ReactNode => {
    const entries = entriesByDir[dir];
    const pad = 8 + depth * 14;
    if (errorByDir[dir]) {
      const msg = errorByDir[dir]!.code === 'NOT_FOUND' ? t('目录不存在', 'Folder not found') : errorByDir[dir]!.message;
      return <div className="breadcrumb-tree-note" style={{ paddingLeft: pad }}>{msg}</div>;
    }
    if (!entries) {
      if (loadingDirs[dir] || depth === 0) {
        return <div className="breadcrumb-tree-note" style={{ paddingLeft: pad }} aria-live="polite">{t('正在读取…', 'Loading…')}</div>;
      }
      return null;
    }
    if (!entries.length) {
      return <div className="breadcrumb-tree-note" style={{ paddingLeft: pad }}>{t('空目录', 'Empty folder')}</div>;
    }
    return entries.map((entry) => {
      if (entry.kind === 'directory') {
        const isOpen = !!expanded[entry.path];
        return (
          <Fragment key={entry.path}>
            <button
              type="button"
              role="treeitem"
              aria-expanded={isOpen}
              className="breadcrumb-tree-row"
              data-entry-kind="directory"
              data-entry-path={entry.path}
              style={{ paddingLeft: pad }}
              onClick={() => toggleDir(entry.path)}
              onContextMenu={(event) => menu.show(event, folderMenu(entry.path), { highlight: event.currentTarget })}
            >
              <span className="breadcrumb-tree-chev" aria-hidden="true"><Icon name="chev" size={13} /></span>
              <span className="breadcrumb-tree-name"><bdi>{entry.name}</bdi></span>
            </button>
            {isOpen ? renderEntries(entry.path, depth + 1) : null}
          </Fragment>
        );
      }
      const isCurrent = entry.path === currentPath;
      return (
        <button
          key={entry.path}
          type="button"
          role="treeitem"
          aria-selected={isCurrent}
          aria-current={isCurrent ? 'page' : undefined}
          className="breadcrumb-tree-row"
          data-entry-kind="file"
          data-entry-path={entry.path}
          data-current={isCurrent ? 'true' : undefined}
          style={{ paddingLeft: pad }}
          onClick={() => openEntry(entry.path)}
          onContextMenu={(event) => menu.show(event, entryMenu(entry.path), { highlight: event.currentTarget })}
        >
          <span className="breadcrumb-tree-icon" aria-hidden="true"><FileTypeIcon path={entry.path} size={14} /></span>
          <span className="breadcrumb-tree-name"><bdi>{entry.name}</bdi></span>
        </button>
      );
    });
  };

  const width = 280;
  const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - width - 8));
  const top = Math.min(anchorRect.bottom + 6, window.innerHeight - 160);
  const maxHeight = Math.max(140, Math.min(380, window.innerHeight - top - 16));

  return <>{createPortal(
    <div
      ref={popoverRef}
      className="breadcrumb-popover"
      style={{ left, top, width, maxHeight }}
    >
      <div className="breadcrumb-tree" role="tree" aria-label={t('目录文件', 'Directory files')}>
        {renderEntries(rootDir, 0)}
      </div>
    </div>,
    document.body,
  )}{menu.element}</>;
}

function FileBreadcrumb({
  projectId,
  workspaceId,
  path,
  lineSuffixText = '',
  root,
  external = false,
  actions,
  fileSpec,
  onOpenFile,
}: {
  projectId: string;
  workspaceId?: string | null;
  path: string;
  lineSuffixText?: string;
  root?: string;
  external?: boolean;
  actions: ReplyActions;
  /** The pane's own file menu, for the crumb of the open file. */
  fileSpec: ContextMenuSpec;
  onOpenFile: (ref: FileRef) => void;
}) {
  useLocale();
  const menu = useContextMenuState();
  const externalView = external || isAbsoluteDisplayPath(path);
  const windowsPath = /^[A-Za-z]:[\\/]/.test(path);
  const posixAbsolute = !windowsPath && path.startsWith('/');
  const clean = path.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  const parts = clean ? clean.split('/').filter(Boolean) : [];
  const sep = windowsPath || (!posixAbsolute && root && root.includes('\\') && !root.startsWith('/')) ? '\\' : '/';
  const navRef = useRef<HTMLElement>(null);
  const [popover, setPopover] = useState<{
    key: string;
    dirPath: string;
    rect: DOMRect;
    triggerEl: HTMLElement;
  } | null>(null);

  useEffect(() => { setPopover(null); }, [projectId, clean, externalView]);

  useLayoutEffect(() => {
    const el = navRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [clean, lineSuffixText]);

  const separator = <span className="file-pane-crumb-sep" aria-hidden="true">{sep}</span>;

  return <>
    <nav ref={navRef} className="file-pane-breadcrumb" aria-label={t('文件路径', 'File path')}>
      {parts.map((part, index) => {
        const isFile = index === parts.length - 1;
        const dirPath = isFile ? parts.slice(0, -1).join('/') : parts.slice(0, index + 1).join('/');
        const externalPrefix = posixAbsolute ? '/' : '';
        const externalSegmentPath = externalPrefix + parts.slice(0, index + 1).join(sep);
        const fullPath = externalView
          ? (isFile ? path + lineSuffixText : externalSegmentPath)
          : fullDisplayPath(root, isFile ? clean : dirPath, isFile ? lineSuffixText : '');
        const segmentKey = isFile ? 'file:' + clean : 'dir:' + dirPath;
        const label = (index === 0 && posixAbsolute ? '/' : '') + (isFile ? part + lineSuffixText : part);
        const isExpanded = !externalView && popover?.key === segmentKey;
        return (
          <span key={segmentKey} className="file-pane-crumb-group"
            onContextMenu={(event) => {
              const crumb = event.currentTarget.querySelector<HTMLElement>('.file-pane-crumb');
              if (menu.show(event, isFile ? fileSpec : folderMenu(externalView ? externalSegmentPath : dirPath), { origin: crumb, highlight: crumb }))
                setPopover(null);
            }}>
            {index > 0 ? separator : null}
            <Tip label={fullPath} align="start" wide disabled={!!popover || menu.isOpen}>
              {externalView ? (
                <span
                  className={isFile ? 'file-pane-crumb file-pane-crumb-file file-pane-crumb-static' : 'file-pane-crumb file-pane-crumb-dir file-pane-crumb-static'}
                  data-crumb-kind={isFile ? 'file' : 'directory'}
                >
                  <bdi>{label}</bdi>
                </span>
              ) : (
                <button
                  type="button"
                  className={isFile ? 'file-pane-crumb file-pane-crumb-file' : 'file-pane-crumb file-pane-crumb-dir'}
                  data-crumb-kind={isFile ? 'file' : 'directory'}
                  data-dir-path={dirPath}
                  aria-haspopup="tree"
                  aria-expanded={isExpanded}
                  onClick={(event) => {
                    const triggerEl = event.currentTarget;
                    const rect = triggerEl.getBoundingClientRect();
                    setPopover((prev) => (prev?.key === segmentKey ? null : { key: segmentKey, dirPath, rect, triggerEl }));
                  }}
                >
                  <bdi>{label}</bdi>
                </button>
              )}
            </Tip>
          </span>
        );
      })}
    </nav>
    {menu.element}
    {!externalView && popover ? (
      <BreadcrumbTreePopover
        projectId={projectId}
        workspaceId={workspaceId}
        rootDir={popover.dirPath}
        currentPath={clean}
        anchorRect={popover.rect}
        triggerEl={popover.triggerEl}
        actions={actions}
        onOpenFile={onOpenFile}
        onClose={() => setPopover(null)}
      />
    ) : null}
  </>;
}

/** Read-only file view for the conversation tools panel (CCD's Files pane). */
export function FilePane({
  projectId,
  workspaceId,
  fileRef,
  actions,
  onOpenWeb,
  projectRoot,
  onProjectRoot,
}: {
  projectId: string;
  workspaceId?: string | null;
  fileRef: FileRef;
  actions: ReplyActions;
  onOpenWeb: (url: string, path?: string) => void;
  projectRoot?: string;
  onProjectRoot?: (root: string) => void;
}) {
  useLocale();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [imgError, setImgError] = useState(false);
  const [source, setSource] = useState(false);
  const wrap = useWordWrap('file');
  const { wrapped } = wrap;
  const [attempt, setAttempt] = useState(0);
  const loadedKeyRef = useRef('');
  const onProjectRootRef = useRef(onProjectRoot);
  onProjectRootRef.current = onProjectRoot;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  useEffect(() => {
    const requestKey = `${projectId}\0${workspaceId ?? ''}\0${fileRef.path}`;
    if (loadedKeyRef.current !== requestKey) {
      loadedKeyRef.current = requestKey;
      setPreview(null);
      setSource(false);
      setZoomed(false);
    }
    const controller = new AbortController();
    setError(null);
    setImgError(false);
    read(
      'files.preview',
      {
        project_id: projectId,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        path: fileRef.path,
      },
      controller.signal,
    ).then((value) => {
      if (controller.signal.aborted) return;
      setPreview(value);
      if (value.root) onProjectRootRef.current?.(value.root);
    }, (failure) => {
      if (controller.signal.aborted) return;
      const apiError = toApiError(failure);
      if (apiError.code === 'NOT_FOUND') actionsRef.current.invalidateLocate?.(fileRef.path);
      setPreview(null);
      setError(apiError);
    });
    return () => controller.abort();
  }, [projectId, workspaceId, fileRef.path, attempt]);

  const path = preview?.path ?? fileRef.path;
  const externalFile = preview?.external === true;
  const normalizedPath = path.replaceAll('\\', '/');
  const directory = normalizedPath.includes('/') ? normalizedPath.slice(0, normalizedPath.lastIndexOf('/')) : '';
  const markdown = preview?.kind === 'text' && MARKDOWN.test(path);
  const svgFile = preview?.kind === 'text' && SVG_FILE.test(path);
  const svgFluid = svgFile && preview?.kind === 'text' ? !svgHasExplicitFixedSize(preview.content) : false;
  const hasPreviewToggle = markdown || svgFile;
  const streamedImage =
    preview?.kind === 'unsupported' &&
    preview.reason === 'too_large' &&
    STREAMABLE_IMAGE.test(path);
  const mediaUrl = projectMediaUrl(projectId, path, workspaceId, externalFile);
  const markdownDisplay = useMemo(
    () =>
      preview?.kind === 'text' && markdown && !source
        ? truncatePreviewText(preview.content, MARKDOWN_PREVIEW_MAX_LINES, MARKDOWN_PREVIEW_MAX_CHARS)
        : preview?.kind === 'docx'
          ? truncatePreviewText(preview.content, MARKDOWN_PREVIEW_MAX_LINES, MARKDOWN_PREVIEW_MAX_CHARS)
          : null,
    [preview, markdown, source],
  );
  const [copiedFull, setCopiedFull] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    setCopiedFull(false);
    window.clearTimeout(copyTimerRef.current);
    return () => window.clearTimeout(copyTimerRef.current);
  }, [preview]);
  // Links inside a previewed document resolve against that document's folder.
  // Images in a document are usually written relative to it (`img/a.png`), unlike reply text.
  const nested = useMemo<ReplyActions>(() => ({
    ...actions,
    openFile: (ref) => actions.openFile(resolveFrom(directory, ref)),
    ...(actions.readPreview ? { readPreview: (target: string, signal?: AbortSignal, scopeKey?: string) => actions.readPreview!(
      /^([\\/]|[A-Za-z]:|\.\.?[\\/])/.test(target) || !directory ? resolveFrom(directory, { path: target }).path
        : directory + '/' + target, signal, scopeKey) } : {}),
  }), [actions, directory]);
  const previewLoadSeqRef = useRef(0);
  const lastPreviewRef = useRef<Preview | null>(null);
  if (lastPreviewRef.current !== preview) {
    lastPreviewRef.current = preview;
    previewLoadSeqRef.current += 1;
  }
  const previewLoadSeq = previewLoadSeqRef.current;
  const filePreviewImageContext = useMemo<ReplyImageContextValue>(
    () => ({ scopeKey: `file-pane:${path}:${previewLoadSeq}` }),
    [path, previewLoadSeq],
  );
  const [zoomed, setZoomed] = useState(false);
  const zoomOpener = useRef<HTMLButtonElement>(null);
  const menu = useContextMenuState();
  const viewerId = useId();
  const capabilities = actions.capabilities;
  const external = (action: 'default' | 'reveal' | 'editor') =>
    void actions.openExternal?.({ path, ...(fileRef.line ? { line: fileRef.line } : {}) }, action);
  const renderImageFallback = (allowSource: boolean) => (
    <div className="file-pane-empty" data-image-error="true">
      <Icon name="image" size={24} />
      <b>{t('图片加载失败', 'Failed to load image')}</b>
      <span>{t('文件可能已损坏、无权访问，或当前格式无法直接解码。', 'The file may be damaged, inaccessible, or in a format that cannot be decoded directly.')}</span>
      <div className="file-pane-note-actions">
        <Button small variant="quiet" icon="refresh" onClick={() => setAttempt((value) => value + 1)}>
          {t('重新读取', 'Reload')}
        </Button>
        {allowSource ? (
          <Button small variant="quiet" icon="code" onClick={() => setSource(true)}>
            {t('查看源码', 'View source')}
          </Button>
        ) : null}
        {actions.openExternal && capabilities?.default_app ? (
          <Button small icon="external" onClick={() => external('default')}>
            {t('用默认应用打开', 'Open with default app')}
          </Button>
        ) : null}
      </div>
    </div>
  );

  // One menu for the file, from its “⋯” button, its breadcrumb and a right-click in its body.
  const fileSpec = fileMenu(
    { path, ...(fileRef.line ? { line: fileRef.line } : {}), ...(fileRef.endLine ? { endLine: fileRef.endLine } : {}) },
    actions,
    {
      open: false,
      extra: [[{
        id: 'refresh',
        label: t('重新读取', 'Reload'),
        icon: menuIcon('refresh'),
        onSelect: () => setAttempt((value) => value + 1),
      }]],
    },
  );
  const openBodyMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    // The full-size image viewer is a child in React but opens over the page. Selected text is
    // left to the page-wide menu, which offers Copy.
    if (event.currentTarget.contains(event.target as Node)) menu.show(event, fileSpec);
  };

  return <section {...(preview?.kind === 'text' && (!hasPreviewToggle || source) ? wrap.props : {})} className="file-pane" aria-label={t('文件预览', 'File preview')} data-external-file={externalFile ? 'true' : undefined}>
    <header className="file-pane-head">
      <FileBreadcrumb
        projectId={projectId}
        workspaceId={workspaceId}
        path={path}
        lineSuffixText={lineSuffix(fileRef)}
        root={preview?.root || projectRoot}
        external={externalFile}
        actions={actions}
        fileSpec={fileSpec}
        onOpenFile={actions.openFile}
      />
      {externalFile ? (
        <Tip label={t('此文件位于当前项目目录之外', 'This file is outside the current project folder')}>
          <span className="file-pane-external-badge">{t('项目外', 'Outside project')}</span>
        </Tip>
      ) : null}
      <div className="file-pane-tools">
        {hasPreviewToggle ? <div className="file-pane-switch" role="group" aria-label={t('显示方式', 'View')}>
          <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>{t('预览', 'Preview')}</button>
          <button type="button" aria-pressed={source} onClick={() => setSource(true)}>{t('源码', 'Source')}</button>
        </div> : null}
        {preview?.kind === 'text' && (!hasPreviewToggle || source) ? wrap.button : null}
        <button
          type="button"
          className="btn quiet sm icon"
          title={t('更多操作', 'More actions')}
          aria-label={t('更多操作', 'More actions')}
          aria-haspopup="menu"
          aria-expanded={menu.isOpen}
          onClick={(event) => menu.openFrom(event.currentTarget, fileSpec, 'end')}
        >
          <Icon name="more" size={16} />
        </button>
      </div>
      {menu.element}
    </header>
    <div className="file-pane-body" onContextMenu={openBodyMenu}>
      {error ? (error.code === 'NOT_FOUND' ? (
        <div className="file-pane-empty" data-file-missing="true">
          <Icon name="file" size={24} />
          <b>{t('文件不存在', 'File not found')}</b>
          <span>{t('该文件可能尚未创建，或已被移动、删除。', 'This file may not have been created yet, or it was moved or deleted.')}</span>
          <Button small variant="quiet" icon="refresh" onClick={() => setAttempt((value) => value + 1)}>{t('重新读取', 'Reload')}</Button>
        </div>
      ) : (
        <div className="file-pane-note"><ErrorNote error={error} onRetry={() => setAttempt((value) => value + 1)} /></div>
      ))
        : !preview ? <div className="file-pane-note" aria-live="polite">{t('正在读取…', 'Loading…')}</div>
          : preview.kind === 'image' ? (imgError ? renderImageFallback(false) : <div className="file-pane-image">
            <button ref={zoomOpener} type="button" title={t('查看大图', 'View image')} onClick={() => setZoomed(true)}>
              <img key={`img:${path}:${attempt}`} src={preview.data_url} alt={fileName(path)} onError={() => setImgError(true)} />
            </button>
            {zoomed ? <StepImageViewer id={viewerId} src={preview.data_url} name={fileName(path)}
              downloadUrl={preview.data_url} downloadName={fileName(path)} index={0} total={1}
              onIndexChange={() => {}} onClose={() => setZoomed(false)} returnFocus={zoomOpener.current} /> : null}
          </div>)
            : preview.kind === 'pdf' ? (
              <Suspense fallback={<div className="file-pane-note" aria-live="polite">{t('正在加载 PDF 预览组件…', 'Loading PDF viewer…')}</div>}>
                <LazyPdfViewer
                  key={`${mediaUrl}:${attempt}`}
                  url={mediaUrl}
                  name={fileName(path)}
                  onOpenDefault={actions.openExternal && capabilities?.default_app ? () => external('default') : undefined}
                />
              </Suspense>
            )
              : preview.kind === 'media' && preview.media_kind === 'video' ? (
                <div className="file-pane-media">
                  <video controls preload="metadata" src={mediaUrl} aria-label={fileName(path)} />
                </div>
              )
                : preview.kind === 'media' && preview.media_kind === 'audio' ? (
                  <div className="file-pane-media file-pane-audio">
                    <div className="file-pane-audio-name">{fileName(path)}</div>
                    <audio controls preload="metadata" src={mediaUrl} aria-label={fileName(path)} />
                  </div>
                )
                  : preview.kind === 'docx' ? <>
                    <div className="file-pane-truncated" role="status">
                      <span>
                        {preview.truncated
                          ? t(
                              `DOCX 文本过长，仅预览前 512 KB${preview.image_count > 0 ? `（已省略 ${preview.image_count} 张内嵌图片）` : ''}。`,
                              `DOCX text truncated to first 512 KB${preview.image_count > 0 ? ` (${preview.image_count} embedded image(s) omitted)` : ''}.`,
                            )
                          : preview.image_count > 0
                            ? t(`DOCX 文档文本预览（已省略 ${preview.image_count} 张内嵌图片）。`, `DOCX text preview (${preview.image_count} embedded image(s) omitted).`)
                            : t('DOCX 文档文本预览。', 'DOCX text preview.')}
                      </span>
                      {actions.openExternal && capabilities?.default_app ? (
                        <span className="file-pane-truncated-actions">
                          <Button small variant="quiet" icon="external" onClick={() => external('default')}>
                            {t('用默认应用打开', 'Open with default app')}
                          </Button>
                        </span>
                      ) : null}
                    </div>
                    <div className="file-pane-md">
                      <ReplyActionsContext.Provider value={nested}>
                        <ReplyImageContext.Provider value={filePreviewImageContext}>
                          <Markdown text={markdownDisplay?.text ?? preview.content} />
                        </ReplyImageContext.Provider>
                      </ReplyActionsContext.Provider>
                    </div>
                  </>
                    : svgFile && !source ? (imgError ? renderImageFallback(true) : <div className="file-pane-image">
                      <button ref={zoomOpener} type="button" title={t('查看大图', 'View image')} onClick={() => setZoomed(true)}>
                        <img
                          key={`svg:${mediaUrl}:${attempt}`}
                          className={svgFluid ? 'file-pane-svg-fluid' : undefined}
                          src={mediaUrl}
                          alt={fileName(path)}
                          onError={() => setImgError(true)}
                        />
                      </button>
                      {zoomed ? <StepImageViewer id={viewerId} src={mediaUrl} name={fileName(path)}
                        downloadUrl={mediaUrl} downloadName={fileName(path)} index={0} total={1}
                        onIndexChange={() => {}} onClose={() => setZoomed(false)} returnFocus={zoomOpener.current} /> : null}
                    </div>)
                      : streamedImage ? (imgError ? renderImageFallback(false) : <div className="file-pane-image">
                        <button ref={zoomOpener} type="button" title={t('查看大图', 'View image')} onClick={() => setZoomed(true)}>
                          <img key={`stream-img:${mediaUrl}:${attempt}`} src={mediaUrl} alt={fileName(path)} onError={() => setImgError(true)} />
                        </button>
                        {zoomed ? <StepImageViewer id={viewerId} src={mediaUrl} name={fileName(path)}
                          downloadUrl={mediaUrl} downloadName={fileName(path)} index={0} total={1}
                          onIndexChange={() => {}} onClose={() => setZoomed(false)} returnFocus={zoomOpener.current} /> : null}
                      </div>)
                        : preview.kind === 'web' ? <div className="file-pane-note">
                          <p>{t('此类文件在浏览器标签中显示。', 'This file type is shown in a browser tab.')}</p>
                          <Button small icon="eye" onClick={() => onOpenWeb(preview.file_url, preview.path)}>{t('在浏览器中打开', 'Open in browser')}</Button>
                        </div>
              : preview.kind === 'unsupported' ? <div className="file-pane-note">
                <p>
                  {preview.reason === 'too_large'
                    ? t(
                        `文件过大（${size(preview.bytes)}），预览上限为 ${limitSize(preview.max_bytes ?? DEFAULT_PREVIEW_MAX_BYTES)}。`,
                        `File is too large (${size(preview.bytes)}); previews are limited to ${limitSize(preview.max_bytes ?? DEFAULT_PREVIEW_MAX_BYTES)}.`,
                      )
                    : t(`不支持预览此类文件（${size(preview.bytes)}）。`, `File previews are not supported for this file type (${size(preview.bytes)}).`)}
                </p>
                {actions.openExternal && capabilities && (capabilities.default_app || capabilities.reveal || (preview.reason === 'too_large' && capabilities.editor)) ? (
                  <div className="file-pane-note-actions">
                    {capabilities.default_app ? (
                      <Button small icon="external" onClick={() => external('default')}>
                        {t('用默认应用打开', 'Open with default app')}
                      </Button>
                    ) : null}
                    {capabilities.reveal ? (
                      <Button small variant="quiet" icon="folder" onClick={() => external('reveal')}>
                        {revealLabel(capabilities)}
                      </Button>
                    ) : null}
                    {preview.reason === 'too_large' && capabilities.editor ? (
                      <Button small variant="quiet" icon="code" onClick={() => external('editor')}>
                        {t(`在 ${capabilities.editor.label} 中打开`, `Open in ${capabilities.editor.label}`)}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
                : markdown && !source ? <>
                  {markdownDisplay?.truncated ? (
                    <div className="file-pane-truncated" role="status">
                      <span>{t('仅预览开头部分：此 Markdown 文件较大，可切换到源码查看完整内容。', 'Showing the beginning of this large Markdown file; switch to Source to browse it in full.')}</span>
                      <span className="file-pane-truncated-actions">
                        <Button small variant="quiet" onClick={() => setSource(true)}>
                          {t('查看完整源码', 'View full source')}
                        </Button>
                        <Button
                          small
                          variant="quiet"
                          onClick={() => {
                            void copyText(preview.content).then(() => {
                              setCopiedFull(true);
                              window.clearTimeout(copyTimerRef.current);
                              copyTimerRef.current = window.setTimeout(() => setCopiedFull(false), 1800);
                            });
                          }}
                        >
                          {copiedFull ? t('已复制', 'Copied') : t('复制全文', 'Copy full text')}
                        </Button>
                      </span>
                    </div>
                  ) : null}
                  <div className="file-pane-md">
                    <ReplyActionsContext.Provider value={nested}>
                      <ReplyImageContext.Provider value={filePreviewImageContext}>
                        <Markdown text={markdownDisplay?.text ?? preview.content} />
                      </ReplyImageContext.Provider>
                    </ReplyActionsContext.Provider>
                  </div>
                </>
                  : preview.kind === 'text' ? <CodeView key={path} code={preview.content} path={path} line={fileRef.line} endLine={fileRef.endLine} wrapped={wrapped} />
                  : null}
    </div>
  </section>;
}

/** CCD's empty Files pane. */
export function FilePaneEmpty() {
  useLocale();
  return <div className="file-pane-empty">
    <Icon name="folder" size={24} />
    <b>{t('打开的文件会显示在这里', 'Open files appear here')}</b>
    <span>{t('点击对话中的文件路径即可在这里打开。', 'Click a file path in the conversation to open it.')}</span>
  </div>;
}

function leadingIndentCols(lineTokens: readonly Token[]): number {
  let cols = 0;
  for (const token of lineTokens) {
    for (let index = 0; index < token.v.length; index++) {
      const ch = token.v[index];
      if (ch === ' ') cols += 1;
      else if (ch === '\t') cols += 2;
      else return Math.min(24, Math.floor(cols / 2) * 2);
    }
  }
  return 0;
}

function CodeView({ code, path, line, endLine, wrapped }: { code: string; path: string; line?: number; endLine?: number; wrapped: boolean }) {
  const { rawLines, totalChars, maxLineChars } = useMemo(() => {
    const normalized = code.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    let widest = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > widest) widest = lines[i].length;
    }
    return { rawLines: lines, totalChars: normalized.length, maxLineChars: widest };
  }, [code]);
  const extension = /\.([\w-]+)$/.exec(path)?.[1] ?? '';
  const count = rawLines.length;
  const virtualized = shouldVirtualizeCode(count, totalChars);
  const digits = Math.max(2, String(count).length);
  const scroller = useRef<HTMLDivElement>(null);
  const linesContainerRef = useRef<HTMLDivElement>(null);
  const targetRow = useRef<HTMLDivElement>(null);
  const first = line && line <= count ? line : undefined;
  const last = first ? Math.min(count, endLine ?? first) : undefined;

  const [viewport, setViewport] = useState({ height: 640, width: 640 });
  const [scrollTop, setScrollTop] = useState(0);
  const [measureVersion, setMeasureVersion] = useState(0);
  const measuredHeights = useRef(new Map<number, number>());
  const rafScrollRef = useRef(0);
  const jumpedRef = useRef<string>('');

  const charsPerLine = Math.max(20, Math.floor((viewport.width - (digits * 7.5 + 48)) / 7.5));

  // Clear measured wrapped heights whenever the document, wrap mode, or width bucket changes.
  useEffect(() => {
    measuredHeights.current.clear();
    setMeasureVersion((v) => v + 1);
  }, [rawLines, wrapped, charsPerLine]);

  // Track viewport height/width for virtual window calculation and wrap estimation.
  useLayoutEffect(() => {
    if (!virtualized) return;
    const element = scroller.current;
    if (!element) return;
    const sync = () => {
      const h = element.clientHeight || 640;
      const w = element.clientWidth || 640;
      setViewport((prev) =>
        Math.abs(prev.height - h) < 2 && Math.abs(prev.width - w) < 12 ? prev : { height: h, width: w },
      );
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [virtualized]);

  useEffect(() => () => {
    if (rafScrollRef.current) cancelAnimationFrame(rafScrollRef.current);
  }, []);

  const offsets = useMemo(() => {
    if (!virtualized) return null;
    void measureVersion;
    return buildLineOffsets(rawLines, DEFAULT_LINE_HEIGHT, wrapped, charsPerLine, measuredHeights.current);
  }, [virtualized, rawLines, wrapped, charsPerLine, measureVersion]);

  const windowSlice = useMemo(() => {
    if (!virtualized || !offsets) {
      return { start: 0, end: count, topHeight: 0, bottomHeight: 0 };
    }
    return visibleLineWindow(offsets, scrollTop, viewport.height);
  }, [virtualized, offsets, scrollTop, viewport.height, count]);

  const lineStates = useMemo(
    () => (virtualized ? buildHighlightLineStates(rawLines, extension) : null),
    [virtualized, rawLines, extension],
  );

  const windowTokens = useMemo(
    () => highlightLinesWindow(rawLines, windowSlice.start, windowSlice.end, extension, lineStates),
    [rawLines, windowSlice.start, windowSlice.end, extension, lineStates],
  );

  // Measure actual heights of rendered rows in wrapped mode and preserve scroll position.
  useLayoutEffect(() => {
    if (!virtualized || !wrapped || !offsets) return;
    const container = linesContainerRef.current;
    const element = scroller.current;
    if (!container || !element) return;
    let changed = false;
    let deltaAbove = 0;
    const currentScrollTop = element.scrollTop;
    const rows = container.querySelectorAll<HTMLElement>('.file-code-row');
    for (const row of rows) {
      const lineNum = Number(row.dataset.line);
      if (!lineNum) continue;
      const idx = lineNum - 1;
      const actual = row.getBoundingClientRect().height;
      if (!actual) continue;
      const prev = offsets[idx + 1] - offsets[idx];
      if (Math.abs(actual - prev) > 0.5) {
        measuredHeights.current.set(idx, actual);
        changed = true;
        if (offsets[idx] + prev <= currentScrollTop) {
          deltaAbove += actual - prev;
        }
      }
    }
    if (changed) {
      if (deltaAbove !== 0) {
        element.scrollTop = Math.max(0, currentScrollTop + deltaAbove);
      }
      setMeasureVersion((v) => v + 1);
    }
  }, [virtualized, wrapped, offsets, windowSlice.start, windowSlice.end]);

  // Jump to requested line number (works both for direct and virtualized views).
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !first) return;
    const jumpKey = `${path}:${first}:${wrapped ? 'w' : 'n'}`;
    const row = targetRow.current;
    if (row) {
      if (jumpedRef.current !== jumpKey) {
        element.scrollTop = Math.max(0, row.offsetTop - 84);
        if (virtualized) setScrollTop(element.scrollTop);
        jumpedRef.current = jumpKey;
      }
      return;
    }
    if (jumpedRef.current === jumpKey) return;
    const targetTop = offsets
      ? Math.max(0, offsets[first - 1] - 84)
      : Math.max(0, (first - 4) * (parseFloat(getComputedStyle(element).getPropertyValue('--file-line')) || DEFAULT_LINE_HEIGHT));
    element.scrollTop = targetTop;
    if (virtualized) setScrollTop(targetTop);
    else jumpedRef.current = jumpKey;
  }, [path, first, wrapped, virtualized, offsets, windowSlice.start, windowSlice.end]);

  const onScroll = virtualized
    ? () => {
        if (rafScrollRef.current) return;
        rafScrollRef.current = requestAnimationFrame(() => {
          rafScrollRef.current = 0;
          const element = scroller.current;
          if (element) setScrollTop(element.scrollTop);
        });
      }
    : undefined;

  const unwrappedMinWidth =
    virtualized && !wrapped
      ? (`calc(var(--file-gutter) + ${Math.min(maxLineChars, 400)}ch + 24px)` as string)
      : undefined;

  return (
    <div
      className="file-code"
      ref={scroller}
      tabIndex={0}
      onScroll={onScroll}
      data-wrapped={wrapped ? 'true' : 'false'}
      data-virtualized={virtualized ? 'true' : undefined}
      style={{ '--file-digits': digits } as CSSProperties}
    >
      <div
        className="file-code-lines"
        ref={linesContainerRef}
        style={unwrappedMinWidth ? { minWidth: unwrappedMinWidth } : undefined}
      >
        {windowSlice.topHeight > 0 ? (
          <div
            className="file-code-spacer"
            data-virtualizer-buffer="before"
            style={{ height: windowSlice.topHeight }}
            aria-hidden="true"
          />
        ) : null}
        {windowTokens.map((lineTokens, offset) => {
          const lineNumber = windowSlice.start + offset + 1;
          const marked = !!first && !!last && lineNumber >= first && lineNumber <= last;
          const indent = leadingIndentCols(lineTokens);
          return (
            <div
              key={lineNumber}
              ref={lineNumber === first ? targetRow : undefined}
              className="file-code-row"
              data-line={lineNumber}
              data-marked={marked ? 'true' : undefined}
            >
              <span className="file-code-ln" aria-hidden="true">{lineNumber}</span>
              <code
                className="file-code-line"
                data-guides={indent > 0 ? 'true' : undefined}
                style={indent > 0 ? ({ '--indent': indent } as CSSProperties) : undefined}
              >
                {lineTokens.length
                  ? lineTokens.map((token, index) =>
                      token.k === 'plain' ? token.v : <span key={index} className={'tk-' + token.k}>{token.v}</span>,
                    )
                  : <br />}
              </code>
            </div>
          );
        })}
        {windowSlice.bottomHeight > 0 ? (
          <div
            className="file-code-spacer"
            data-virtualizer-buffer="after"
            style={{ height: windowSlice.bottomHeight }}
            aria-hidden="true"
          />
        ) : null}
      </div>
    </div>
  );
}
