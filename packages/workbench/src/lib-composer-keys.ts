export type ComposerKey = {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

/**
 * `send` is plain Enter, `alt-send` is Alt+Enter alternate delivery mode, and `edit-last`
 * offers to pull the latest queued/paused interjection into inline edit.
 * Callers that do not opt in preserve the legacy behaviour: Alt+Enter stays a newline
 * and ArrowUp stays a caret move.
 */
export type ComposerKeyAction = 'native' | 'ignore' | 'send' | 'alt-send' | 'edit-last';

/** Delivery mode for follow-up messages submitted while an active turn is running. */
export type ComposerDeliveryMode = 'auto' | 'queue' | 'steer';

export interface ComposerKeysOptions {
  /** Alt+Enter triggers the alternate send mode instead of inserting a newline. */
  altEnter?: boolean;
  /** An unmodified ArrowUp offers to edit the last queued/paused interjection. */
  arrowUp?: boolean;
}

/** Alternates between `queue` and `steer` when Alt+Enter or the secondary action is triggered. */
export function alternateDeliveryMode(primary: ComposerDeliveryMode): 'queue' | 'steer' {
  return primary === 'steer' ? 'queue' : 'steer';
}

/** Only an unmodified ArrowUp on an empty composer with a handler pulls the latest queued item. */
export function shouldEditLastQueued(params: {
  action: ComposerKeyAction;
  isEmpty: boolean;
  hasHandler: boolean;
}): boolean {
  return params.action === 'edit-last' && params.isEmpty && params.hasHandler;
}

/** An IME's candidate-confirming Enter must never submit the chat. */
export function createComposerKeys(
  now = () => performance.now(),
  options: ComposerKeysOptions = {},
) {
  let composing = false;
  let compositionEndedAt = -Infinity;
  return {
    compositionStart() {
      composing = true;
    },
    compositionEnd() {
      composing = false;
      compositionEndedAt = now();
    },
    keyDown(event: ComposerKey): ComposerKeyAction {
      if (event.key === 'ArrowUp') {
        if (!options.arrowUp) return 'native';
        if (composing || event.isComposing || event.keyCode === 229) return 'native';
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.repeat) {
          return 'native';
        }
        return 'edit-last';
      }
      if (event.key !== 'Enter') return 'native';
      if (composing || event.isComposing || event.keyCode === 229) return 'native';
      // Some engines dispatch compositionend before the Enter that confirmed it.
      // Keyup clears this guard, so the user's next Enter sends immediately.
      if (now() - compositionEndedAt < 80) return 'ignore';
      // Shift+Enter always inserts a newline.
      if (event.shiftKey) return 'native';
      if (event.altKey) {
        if (!options.altEnter) return 'native';
        return event.repeat ? 'ignore' : 'alt-send';
      }
      return event.repeat ? 'ignore' : 'send';
    },
    keyUp(event: Pick<ComposerKey, 'key'>) {
      if (event.key === 'Enter' && !composing) compositionEndedAt = -Infinity;
    },
    reset() {
      composing = false;
      compositionEndedAt = -Infinity;
    },
  };
}

/** Ensures a scrollable <textarea> reveals a newly added trailing blank line or pasted end. */
export function scheduleTextareaScrollToCaretEnd(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  const sync = () => {
    if (!el.isConnected) return;
    if (el.scrollHeight <= el.clientHeight) return;
    if (el.selectionStart === el.selectionEnd && el.selectionEnd === el.value.length) {
      el.scrollTop = el.scrollHeight;
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      sync();
      requestAnimationFrame(sync);
    });
  } else {
    sync();
  }
}

// macOS WKWebView can fall through arrow-key handling at input boundaries and insert legacy
// Cocoa arrow control characters (U+001C..U+001F, U+F700..U+F703) that render as missing glyphs.
const STRAY_ARROW_CONTROL_FULL_RE = /^[\u001c-\u001f\uf700-\uf703]+$/;
const STRAY_ARROW_CONTROL_GLOBAL_RE = /[\u001c-\u001f\uf700-\uf703]/g;

export function isStrayArrowControlInsert(
  inputType: string | null | undefined,
  data: string | null | undefined,
): boolean {
  return (
    inputType === 'insertText' &&
    typeof data === 'string' &&
    STRAY_ARROW_CONTROL_FULL_RE.test(data)
  );
}

export function stripStrayArrowControlChars(text: string): string {
  return text.replace(STRAY_ARROW_CONTROL_GLOBAL_RE, '');
}
