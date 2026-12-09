import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx } from '@milkdown/kit/core';
import {
  commonmark,
  removeLinkCommand,
  setLinkCommand,
  toggleBlockquoteCommand,
  toggleBulletListCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleOrderedListCommand,
  toggleStrongCommand,
  wrapInHeadingCommand,
} from '@milkdown/kit/preset/commonmark';
import { gfm, insertTableCommand, toggleTaskListCommand } from '@milkdown/kit/preset/gfm';
import { history, redoCommand, undoCommand } from '@milkdown/kit/plugin/history';
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener';
import { callCommand } from '@milkdown/kit/utils';
import '@milkdown/kit/prose/view/style/prosemirror.css';
import '@milkdown/kit/prose/tables/style/tables.css';
import { t, useLocale } from './lib-i18n.ts';

/**
 * Milkdown WYSIWYG Markdown editor (Typora feel). Loaded on demand so no Milkdown or
 * ProseMirror weight reaches the first paint.
 *
 * Fidelity rule: the Markdown source string owned by the stage stays the only truth.
 * A change is reported only when the user produced an edit intent and the serialized
 * Markdown differs from the text the stage currently holds, so merely opening a file
 * can never mark it dirty nor write Milkdown's re-serialized Markdown back to the
 * repository. An external replacement remounts this component (the stage bumps its key)
 * instead of pushing text into a live editor, which keeps normalization out of the diff.
 */

export interface MdEditorBridge {
  /** Deliver a pending debounced Markdown update immediately. */
  flush: () => void;
}

export interface MdEditorProps {
  value: string;
  readOnly?: boolean;
  onChange: (next: string) => void;
  /** Ctrl+S / Cmd+S inside the editor. */
  onSave?: () => void;
  /** Stable holder the stage uses to flush a pending update before it saves. */
  bridge?: { current: MdEditorBridge | null };
}

interface ToolbarAction {
  id: string;
  group: number;
  label: string;
  title: () => string;
  run: (editor: Editor) => void;
}

function heading(level: number) {
  return (editor: Editor) => {
    const key = wrapInHeadingCommand.key;
    if (key) editor.action(callCommand(key, level));
  };
}

// Command keys are assigned when a plugin loads, so every run guards on `key` and the
// toolbar stays disabled until `editor.create()` has resolved.
const TOOLBAR: ToolbarAction[] = [
  { id: 'h1', group: 0, label: 'H1', title: () => t('一级标题', 'Heading 1'), run: heading(1) },
  { id: 'h2', group: 0, label: 'H2', title: () => t('二级标题', 'Heading 2'), run: heading(2) },
  { id: 'h3', group: 0, label: 'H3', title: () => t('三级标题', 'Heading 3'), run: heading(3) },
  {
    id: 'strong',
    group: 1,
    label: 'B',
    title: () => t('粗体', 'Bold'),
    run: (editor) => {
      const key = toggleStrongCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'emphasis',
    group: 1,
    label: 'I',
    title: () => t('斜体', 'Italic'),
    run: (editor) => {
      const key = toggleEmphasisCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'code',
    group: 1,
    label: '</>',
    title: () => t('行内代码', 'Inline code'),
    run: (editor) => {
      const key = toggleInlineCodeCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'bullet',
    group: 2,
    label: '•',
    title: () => t('无序列表', 'Bullet list'),
    run: (editor) => {
      const key = toggleBulletListCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'ordered',
    group: 2,
    label: '1.',
    title: () => t('有序列表', 'Numbered list'),
    run: (editor) => {
      const key = toggleOrderedListCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'task',
    group: 2,
    label: '☑',
    title: () => t('任务列表', 'Task list'),
    run: (editor) => {
      const key = toggleTaskListCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'quote',
    group: 3,
    label: '❝',
    title: () => t('引用', 'Quote'),
    run: (editor) => {
      const key = toggleBlockquoteCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'table',
    group: 3,
    label: '▦',
    title: () => t('插入表格', 'Insert table'),
    run: (editor) => {
      const key = insertTableCommand.key;
      if (key) editor.action(callCommand(key, { row: 3, col: 3 }));
    },
  },
  {
    id: 'undo',
    group: 4,
    label: '↶',
    title: () => t('撤销', 'Undo'),
    run: (editor) => {
      const key = undoCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
  {
    id: 'redo',
    group: 4,
    label: '↷',
    title: () => t('重做', 'Redo'),
    run: (editor) => {
      const key = redoCommand.key;
      if (key) editor.action(callCommand(key));
    },
  },
];

export function MdEditor({ value, readOnly = false, onChange, onSave, bridge }: MdEditorProps) {
  useLocale();
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkHref, setLinkHref] = useState('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const valueRef = useRef(value);
  valueRef.current = value;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const userIntentRef = useRef(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let created = false;
    const editor = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, host);
        ctx.set(defaultValueCtx, valueRef.current);
        ctx.set(editorViewOptionsCtx, {
          ...ctx.get(editorViewOptionsCtx),
          editable: () => !readOnlyRef.current,
        });
        ctx.get(listenerCtx).markdownUpdated((_ctx, markdown, prevMarkdown) => {
          // Loading, focusing, clicking, copying and normalizing never count as an edit:
          // only a real editing intent plus an actual document change reaches the stage.
          if (!userIntentRef.current) return;
          if (markdown === prevMarkdown || markdown === valueRef.current) return;
          onChangeRef.current(markdown);
        });
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(listener);
    void editor
      .create()
      .then(() => {
        created = true;
        if (disposed) {
          void editor.destroy();
          return;
        }
        editorRef.current = editor;
        userIntentRef.current = false;
        setReady(true);
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      editorRef.current = null;
      setReady(false);
      if (created) void editor.destroy();
    };
  }, []);

  useEffect(() => {
    if (!bridge) return;
    bridge.current = {
      flush: () => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.action((ctx) => {
          ctx.get(listenerCtx).flush();
        });
      },
    };
    return () => {
      bridge.current = null;
    };
  }, [bridge]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !ready) return;
    editor.action((ctx) => {
      ctx.get(editorViewCtx).setProps({ editable: () => !readOnlyRef.current });
    });
  }, [readOnly, ready]);

  const runAction = (action: ToolbarAction) => {
    const editor = editorRef.current;
    if (!editor || !ready) return;
    userIntentRef.current = true;
    action.run(editor);
  };

  const applyLink = () => {
    const editor = editorRef.current;
    const href = linkHref.trim();
    setLinkOpen(false);
    setLinkHref('');
    if (!editor || !ready) return;
    userIntentRef.current = true;
    if (href) {
      const key = setLinkCommand.key;
      if (key) editor.action(callCommand(key, { href }));
      return;
    }
    const key = removeLinkCommand.key;
    if (key) editor.action(callCommand(key));
  };

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      onSaveRef.current?.();
      return;
    }
    const navKeys = new Set([
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
      'PageUp', 'PageDown', 'Home', 'End', 'Escape', 'Tab',
      'Shift', 'Control', 'Alt', 'Meta', 'CapsLock',
    ]);
    if (navKeys.has(event.key)) return;
    if ((event.ctrlKey || event.metaKey) && ['a', 'c', 'f'].includes(event.key.toLowerCase())) return;
    userIntentRef.current = true;
  };

  return (
    <div
      className='doc-stage-md'
      onBeforeInputCapture={() => {
        userIntentRef.current = true;
      }}
      onPasteCapture={() => {
        userIntentRef.current = true;
      }}
      onCutCapture={() => {
        userIntentRef.current = true;
      }}
      onDropCapture={() => {
        userIntentRef.current = true;
      }}
      onKeyDownCapture={onKeyDownCapture}
    >
      {readOnly ? null : (
        <div className='doc-stage-md-toolbar' role='toolbar' aria-label={t('Markdown 格式', 'Markdown formatting')}>
          {TOOLBAR.map((action, index) => (
            <Fragment key={action.id}>
              {index > 0 && TOOLBAR[index - 1]?.group !== action.group ? (
                <span className='doc-stage-md-sep' aria-hidden='true' />
              ) : null}
              <button
                type='button'
                className='doc-stage-md-tool'
                title={action.title()}
                aria-label={action.title()}
                disabled={!ready}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runAction(action)}
              >
                {action.label}
              </button>
            </Fragment>
          ))}
          <span className='doc-stage-md-sep' aria-hidden='true' />
          <button
            type='button'
            className='doc-stage-md-tool'
            title={t('插入链接', 'Insert link')}
            aria-label={t('插入链接', 'Insert link')}
            aria-expanded={linkOpen}
            disabled={!ready}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setLinkOpen((open) => !open)}
          >
            {t('链接', 'Link')}
          </button>
          {linkOpen ? (
            <input
              className='doc-stage-md-link'
              type='url'
              value={linkHref}
              autoFocus
              placeholder='https://'
              aria-label={t('链接地址', 'Link URL')}
              onChange={(event) => setLinkHref(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyLink();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  setLinkOpen(false);
                }
              }}
            />
          ) : null}
        </div>
      )}
      {failed ? (
        <div className='doc-stage-md-error'>
          {t('所见即所得编辑器加载失败，请改用源码模式。', 'The WYSIWYG editor failed to load. Use source mode instead.')}
        </div>
      ) : null}
      <div ref={hostRef} />
    </div>
  );
}
