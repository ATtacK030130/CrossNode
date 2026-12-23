import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { t, useLocale } from './lib-i18n.ts';
import { createStore, useStore } from './lib-store.ts';
import type { Data } from './lib-api.ts';
import { fileKind, fileName, lineSuffix, type BareFileRef, type FileRef } from './lib-file-refs.ts';
import { useContextMenuState } from './ui-context-menu.tsx';
import { fileMenu, linkMenu } from './ui-menu-items.tsx';
import { FileTypeIcon } from './ui-file-icons.tsx';
import './styles-file-viewer.css';

export type ExternalAction = 'default' | 'reveal' | 'editor';
export type FileCapabilities = Data<'files.external_capabilities'>;
export type FilePreview = Data<'files.preview'>;

/**
 * What the conversation tools panel lets a reply do with its links and file paths.
 * Without a provider, file references stay plain code and links use the default browser.
 */
export type ReplyActions = {
  openFile: (ref: FileRef) => void;
  /** Resolves false when the action was refused; the caller may fall back to the pane. */
  openExternal?: (ref: FileRef, action: ExternalAction) => Promise<boolean>;
  capabilities?: FileCapabilities | null;
  /** Adds the path to this conversation's message box (CCD "Attach as context"). */
  attach?: (ref: FileRef) => void;
  openUrlInPanel?: (url: string) => void;
  /** Reads a project file for inline display (reply images); paths resolve like openFile. */
  readPreview?: (path: string, signal?: AbortSignal, scopeKey?: string) => Promise<FilePreview>;
  /** Project paths of files with exactly this name, shallowest first. */
  locate?: (name: string) => Promise<string[]>;
  /** Synchronous pure cache lookup for `locate`; returns undefined on a cache miss. */
  peekLocate?: (name: string) => string[] | undefined;
  /** Evicts cached locate entries for a file path or basename after deletion/NOT_FOUND. */
  invalidateLocate?: (pathOrName: string) => void;
  /** Optional hint that a previewable HTML file reference appeared in the conversation. */
  onPreviewFileHint?: (path: string) => void;
  /** Quotes text into this conversation's message box, as the selection Quote action does. */
  quote?: (text: string) => void;
};
export const ReplyActionsContext = createContext<ReplyActions | null>(null);
export const useReplyActions = () => useContext(ReplyActionsContext);

/** Where a plain click on a reply link goes; Ctrl/⌘-click uses the other target, as in CCD. */
const LINK_PREFERENCE = 'crossnode.reply-links.v1';
export const linkTarget = createStore<'default' | 'panel'>((() => {
  try { return localStorage.getItem(LINK_PREFERENCE) === 'panel' ? 'panel' : 'default'; } catch { return 'default'; }
})());
linkTarget.subscribe(() => { try { localStorage.setItem(LINK_PREFERENCE, linkTarget.get()); } catch { /* storage disabled */ } });

export { copyText } from './lib-clipboard.ts';

const modifier = () => /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

/** A web link in a reply. The desktop shell hands new-window requests to the default browser. */
export function ReplyLink({ href, children }: { href: string; children: ReactNode }) {
  useLocale();
  const menu = useContextMenuState();
  const panel = useReplyActions()?.openUrlInPanel;
  const preferPanel = useStore(linkTarget) === 'panel';
  const external = () => { window.open(href, '_blank', 'noopener,noreferrer'); };
  const hint = panel ? (preferPanel
    ? t(`${modifier()}+点击在默认浏览器中打开`, `${modifier()}-click to open in your default browser`)
    : t(`${modifier()}+点击在侧边浏览器中打开`, `${modifier()}-click to open in the side browser`)) : '';
  return <>
    <a href={href} target="_blank" rel="noopener noreferrer" title={hint ? href + '\n' + hint : href}
      onContextMenu={(event) => menu.show(event, linkMenu(href, panel ? {
        openPanel: () => panel(href),
        extra: [{ id: 'prefer-panel', label: t('链接默认在侧边浏览器中打开', 'Open links in side browser'),
          checked: preferPanel, onSelect: () => linkTarget.set(preferPanel ? 'default' : 'panel') }],
      } : {}))}
      onClick={(event) => {
        if (!panel || event.shiftKey || event.altKey) return;
        if (preferPanel !== (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          panel(href);
        } else if (event.ctrlKey || event.metaKey) {
          // A modified click is not a new-window request in every shell; open it explicitly.
          event.preventDefault();
          external();
        }
      }}>{children}</a>
    {menu.element}
  </>;
}

/**
 * A file name quoted without its folder. It becomes a chip only once the project has a file
 * with that name (the shallowest when several match); until then, or if none, it stays code.
 */
export function BareFileChip({ bare, fallback }: { bare: BareFileRef; fallback: ReactNode }) {
  const actions = useReplyActions();
  const locate = actions?.locate;
  const peekLocate = actions?.peekLocate;
  const cached = peekLocate?.(bare.name);
  const cachedPath = cached !== undefined ? (cached[0] ?? null) : undefined;
  const [resolved, setResolved] = useState<{
    locate: ReplyActions['locate'];
    name: string;
    path: string | null;
  } | null>(() => (cachedPath !== undefined ? { locate, name: bare.name, path: cachedPath } : null));
  useEffect(() => {
    if (cachedPath !== undefined) {
      setResolved((previous) =>
        previous &&
        previous.locate === locate &&
        previous.name === bare.name &&
        previous.path === cachedPath
          ? previous
          : { locate, name: bare.name, path: cachedPath },
      );
      return;
    }
    if (!locate) {
      setResolved(null);
      return;
    }
    let alive = true;
    locate(bare.name).then(
      (matches) => {
        if (alive) setResolved({ locate, name: bare.name, path: matches[0] ?? null });
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [locate, bare.name, cachedPath]);
  const path =
    cachedPath !== undefined
      ? cachedPath
      : resolved && resolved.locate === locate && resolved.name === bare.name
        ? resolved.path
        : null;
  if (!path) return <>{fallback}</>;
  return <FileChip fileRef={{ path, ...(bare.line ? { line: bare.line } : {}), ...(bare.endLine ? { endLine: bare.endLine } : {}) }}
    fallback={fallback} />;
}

/** CCD-style file chip: type icon and file name; the full path is in the tooltip, menu and for screen readers. */
export function FileChip({ fileRef, children, fallback }: {
  fileRef: FileRef; children?: ReactNode; fallback: ReactNode;
}) {
  useLocale();
  const actions = useReplyActions();
  const menu = useContextMenuState();
  const previewHint = actions?.onPreviewFileHint;
  useEffect(() => {
    if (previewHint && /\.(?:html|htm)$/i.test(fileRef.path.trim().replace(/[?#].*$/, ''))) {
      previewHint(fileRef.path);
    }
  }, [previewHint, fileRef.path]);
  if (!actions) return <>{fallback}</>;
  const full = fileRef.path + lineSuffix(fileRef);
  const label = children ?? fileName(fileRef.path) + lineSuffix(fileRef);
  // The name takes the type's hue (darkened for contrast in CSS); untyped files keep the link accent.
  const hue = fileKind(fileRef.path).color;
  const canDefault = !!actions.openExternal && !!actions.capabilities?.default_app;
  return <>
    <button type="button" className="md-file" data-menu-open={menu.isOpen ? '' : undefined}
      data-hue={hue ? '' : undefined} style={hue ? { '--file-hue': hue } as CSSProperties : undefined}
      title={canDefault ? full + '\n' + t(`${modifier()}+点击用默认应用打开`, `${modifier()}-click to open with the default app`) : full}
      onClick={(event) => {
        if (canDefault && (event.ctrlKey || event.metaKey)) {
          void actions.openExternal!(fileRef, 'default').then((opened) => { if (!opened) actions.openFile(fileRef); });
          return;
        }
        actions.openFile(fileRef);
      }}
      onContextMenu={(event) => menu.show(event, fileMenu(fileRef, actions))}>
      <FileTypeIcon path={fileRef.path} size={14} />
      <span className="md-file-name"><bdi>{label}</bdi></span>
      {children === undefined && fileName(fileRef.path) !== fileRef.path
        ? <span className="md-file-sr">{' — ' + full}</span> : null}
    </button>
    {menu.element}
  </>;
}
