import type { MouseEvent as ReactMouseEvent } from 'react';
import { quoteInlinePreview } from './lib-quote.ts';
import { selectionAt, useContextMenuState, menuAnchor, type ContextMenuSpec } from './ui-context-menu.tsx';
import { copyItem, quoteItem, selectionMenu, type SelectionActions } from './ui-menu-items.tsx';

/** The menu of one message: quote it, copy it, then whatever the transcript adds. */
export function messageMenu({ title, meta, text, copyLabel, copied, onQuote, extra = [] }: {
  title: string;
  meta?: string;
  text: string;
  copyLabel?: string;
  copied?: string;
  onQuote?: () => void;
  extra?: ContextMenuSpec['groups'];
}): ContextMenuSpec {
  return {
    label: title,
    header: { title, meta, preview: quoteInlinePreview(text, 40) || undefined },
    groups: [
      [...(onQuote && text.trim() ? [quoteItem(onQuote)] : []), copyItem(text, { label: copyLabel, done: copied, disabled: !text.trim() })],
      ...extra,
    ],
  };
}

/**
 * Context menus for a transcript outside the main conversation (side questions, team members,
 * subagents): selected text first, then the message under the pointer. Links, files, code blocks
 * and steps inside it claim the event before it gets here.
 */
export function useTranscriptMenu({ selection, message }: {
  /** What selected text can do besides Copy; `log` is the element carrying the handler. */
  selection?: (log: HTMLElement) => SelectionActions;
  message?: (target: HTMLElement) => { spec: ContextMenuSpec; element: HTMLElement } | null;
}) {
  const menu = useContextMenuState();
  const onContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target instanceof HTMLElement ? event.target : event.target instanceof Element ? event.target.parentElement : null;
    if (!target) return;
    const anchor = menuAnchor(event, target);
    const hit = selectionAt(anchor.x, anchor.y, event.currentTarget);
    if (hit) {
      menu.show(event, selectionMenu(hit.text, selection?.(event.currentTarget)), { overSelection: true });
      return;
    }
    const found = message?.(target);
    if (found) menu.show(event, found.spec, { highlight: found.element });
  };
  return { onContextMenu, element: menu.element };
}
