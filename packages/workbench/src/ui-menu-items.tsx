import { t } from './lib-i18n.ts';
import { copyText, downloadUrl } from './lib-clipboard.ts';
import { fileName, lineSuffix, type FileRef } from './lib-file-refs.ts';
import { quoteInlinePreview } from './lib-quote.ts';
import { toast } from './lib-store.ts';
import { shortcut, type ContextMenuItem, type ContextMenuSpec } from './ui-context-menu.tsx';
import type { FileCapabilities, ReplyActions } from './ui-file-refs.tsx';
import { Icon, type IconName } from './ui-icons.tsx';

/**
 * The one vocabulary for context menus: each action has a single label, icon and feedback here,
 * and every region builds its menu from these. Items read in this order: open, quote or attach,
 * copy, arrange, then destructive actions in a group of their own.
 */
export const menuIcon = (name: IconName) => <Icon name={name} size={16} />;

/** Runs a copy and says how it went. */
export async function copyWithToast(text: string, done?: string) {
  if (await copyText(text)) toast(done ?? t('已复制', 'Copied'), 'ok');
  else toast(t('复制失败，请重试', 'Copy failed. Try again.'), 'bad');
}

export function copyItem(text: string, options: {
  id?: string; label?: string; done?: string; icon?: IconName; shortcut?: string; disabled?: boolean;
} = {}): ContextMenuItem {
  return {
    id: options.id ?? 'copy',
    label: options.label ?? t('复制', 'Copy'),
    icon: menuIcon(options.icon ?? 'copy'),
    shortcut: options.shortcut,
    disabled: options.disabled,
    onSelect: () => void copyWithToast(text, options.done),
  };
}

export function copyPathItem(paths: string | readonly string[]): ContextMenuItem {
  const list = typeof paths === 'string' ? [paths] : paths;
  return copyItem(list.join('\n'), {
    id: 'copy-path',
    label: list.length === 1 ? t('复制路径', 'Copy path') : t('复制 {0} 个路径', 'Copy {0} paths', { 0: list.length }),
    done: t('已复制路径', 'Path copied'),
  });
}

export const copyLinkItem = (url: string): ContextMenuItem => copyItem(url, {
  id: 'copy-link', icon: 'link', label: t('复制链接', 'Copy link'), done: t('已复制链接', 'Link copied'),
});

export const copyConversationLinkItem = (url: string): ContextMenuItem => copyItem(url, {
  id: 'copy-link', icon: 'link', label: t('复制会话链接', 'Copy conversation link'),
  done: t('会话链接已复制', 'Conversation link copied'),
});

export const openFileItem = (onSelect: () => void): ContextMenuItem => ({
  id: 'open', label: t('打开文件', 'Open file'), icon: menuIcon('file'), onSelect,
});

export const openSubagentItem = (onSelect: () => void): ContextMenuItem => ({
  id: 'open-subagent', label: t('打开子任务', 'Open subtask'), icon: menuIcon('agents'), onSelect,
});

/** A fact about the object, read in the menu; choosing it copies the value. */
export const infoItem = (id: string, label: string, value: string): ContextMenuItem => ({
  id, label, description: value, title: value, icon: menuIcon('info'), onSelect: () => void copyWithToast(value),
});

export const viewImageItem = (onSelect: () => void): ContextMenuItem => ({
  id: 'view', label: t('查看大图', 'View image'), icon: menuIcon('eye'), onSelect,
});

export const copyImageItem = (onSelect: () => void): ContextMenuItem => ({
  id: 'copy-image', label: t('复制图片', 'Copy image'), icon: menuIcon('image'), onSelect,
});

export const saveImageItem = (url: string, name: string, saveAs?: () => void): ContextMenuItem => ({
  id: 'save-image', label: saveAs ? t('图片另存为', 'Save image as') : t('保存图片', 'Save image'),
  icon: menuIcon('download'), onSelect: saveAs ?? (() => downloadUrl(url, name)),
});

export const quoteItem = (onSelect: () => void, keys?: string): ContextMenuItem => ({
  id: 'quote', label: t('引用到输入框', 'Quote in message'), icon: menuIcon('quote'),
  shortcut: keys ? shortcut(keys) : undefined, onSelect,
});

export const sideQuestionItem = (onSelect: () => void, keys?: string): ContextMenuItem => ({
  id: 'side', label: t('旁路提问', 'Side Question'), icon: menuIcon('sideQuestion'),
  shortcut: keys ? shortcut(keys) : undefined, onSelect,
});

export const attachItem = (onSelect: () => void): ContextMenuItem => ({
  id: 'attach', label: t('添加到输入框', 'Attach as context'), icon: menuIcon('plus'), onSelect,
});

export const recordsItem = (onSelect: () => void): ContextMenuItem => ({
  id: 'records', label: t('执行记录', 'Execution records'), icon: menuIcon('records'), onSelect,
});

export function revealLabel(capabilities?: FileCapabilities | null) {
  return capabilities?.platform === 'darwin' ? t('在访达中显示', 'Reveal in Finder')
    : capabilities?.platform === 'win32' ? t('在资源管理器中显示', 'Show in Explorer')
      : t('在文件夹中显示', 'Show in folder');
}

/** The external actions offered for a project file, in CCD's order. */
export function externalFileItems(ref: FileRef, actions: ReplyActions | null | undefined): ContextMenuItem[] {
  const run = actions?.openExternal, capabilities = actions?.capabilities;
  if (!run || !capabilities) return [];
  return [
    ...(capabilities.editor ? [{ id: 'editor', label: t(`在 ${capabilities.editor.label} 中打开`, `Open in ${capabilities.editor.label}`),
      icon: menuIcon('code'), onSelect: () => void run(ref, 'editor') }] : []),
    ...(capabilities.default_app ? [{ id: 'default', label: t('用默认应用打开', 'Open with default app'),
      icon: menuIcon('external'), onSelect: () => void run(ref, 'default') }] : []),
    ...(capabilities.reveal ? [{ id: 'reveal', label: revealLabel(capabilities),
      icon: menuIcon('folder'), onSelect: () => void run(ref, 'reveal') }] : []),
  ];
}

/**
 * The menu of a project file wherever it appears: a chip, a tab, a tree row or a changed file.
 * `open: false` leaves out the open item where the file is already showing; `first` and `extra`
 * add the region's own items before the shared ones and in a group after them.
 */
export function fileMenu(ref: FileRef, actions: ReplyActions | null | undefined, options: {
  open?: false | (() => void);
  first?: ContextMenuItem[];
  extra?: ContextMenuItem[][];
  meta?: string;
} = {}): ContextMenuSpec {
  const { open, first = [], extra = [], meta } = options;
  const onOpen = open === false ? undefined : open ?? (actions ? () => actions.openFile(ref) : undefined);
  const full = ref.path + lineSuffix(ref);
  const attach = actions?.attach;
  return {
    label: t('文件', 'File'),
    header: { title: t('文件', 'File'), meta, preview: fileName(ref.path) + lineSuffix(ref) },
    groups: [
      [...first, ...(onOpen ? [openFileItem(onOpen)] : []), ...externalFileItems(ref, actions)],
      [...(attach ? [attachItem(() => attach(ref))] : []), copyPathItem(full)],
      ...extra,
    ],
  };
}

/** The menu of a web link. `openPanel` opens it in the side browser where there is one. */
export function linkMenu(url: string, options: { openPanel?: () => void; extra?: ContextMenuItem[] } = {}): ContextMenuSpec {
  const { openPanel, extra = [] } = options;
  return {
    label: t('链接', 'Link'),
    header: { title: t('链接', 'Link'), preview: url },
    groups: [
      [
        { id: 'open', label: t('在默认浏览器中打开', 'Open in default browser'), icon: menuIcon('external'),
          onSelect: () => { window.open(url, '_blank', 'noopener,noreferrer'); } },
        ...(openPanel ? [{ id: 'panel', label: t('在侧边浏览器中打开', 'Open in side browser'), icon: menuIcon('globe'),
          onSelect: openPanel }] : []),
        copyLinkItem(url),
      ],
      extra,
    ],
  };
}

export interface SelectionActions {
  onQuote?: () => void;
  onSideQuestion?: () => void;
}

/** The menu of selected text. Running a quote clears the page selection first. */
export function selectionMenu(text: string, { onQuote, onSideQuestion }: SelectionActions = {}): ContextMenuSpec {
  const cleared = (run: () => void) => () => { window.getSelection()?.removeAllRanges(); run(); };
  return {
    label: t('选中文字', 'Selected text'),
    header: {
      title: t('选中文字', 'Selected text'),
      meta: t('{0} 字', '{0} characters', { 0: [...text.trim()].length }),
      preview: '“' + quoteInlinePreview(text, 40) + '”',
    },
    groups: [[
      ...(onQuote ? [quoteItem(cleared(onQuote), 'Mod+L')] : []),
      ...(onSideQuestion ? [sideQuestionItem(cleared(onSideQuestion), 'Mod+E')] : []),
      copyItem(text, { shortcut: shortcut('Mod+C') }),
    ]],
  };
}
