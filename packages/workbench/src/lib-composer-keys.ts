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
 * `send` is plain Enter and `alt-send` is Alt+Enter alternate delivery mode. The queue keys match
 * Claude Code: `send-all` is Ctrl/Cmd+Enter, `take-back` offers ArrowUp to pull queued messages
 * back into the composer, and `interrupt` is Escape.
 * Callers that do not opt in preserve the legacy behaviour: Alt+Enter stays a newline, Ctrl+Enter
 * sends, and ArrowUp and Escape stay with the browser.
 */
export type ComposerKeyAction = 'native' | 'ignore' | 'send' | 'alt-send' | 'send-all' | 'take-back' | 'interrupt';

/** Delivery mode for follow-up messages submitted while an active turn is running. */
export type ComposerDeliveryMode = 'auto' | 'queue' | 'steer';

export interface ComposerKeysOptions {
  /** Alt+Enter triggers the alternate send mode instead of inserting a newline. */
  altEnter?: boolean;
  /** Ctrl/Cmd+Enter sends the draft together with everything queued. */
  ctrlEnter?: boolean;
  /** An unmodified ArrowUp offers to take queued messages back into the composer. */
  arrowUp?: boolean;
  /** Escape offers to interrupt the running reply. */
  escape?: boolean;
}

/** Alternates between `queue` and `steer` when Alt+Enter or the secondary action is triggered. */
export function alternateDeliveryMode(primary: ComposerDeliveryMode): 'queue' | 'steer' {
  return primary === 'steer' ? 'queue' : 'steer';
}

/** Popups that close on Escape themselves, so the key must not also interrupt the reply. */
const OVERLAYS = 'dialog[open], [aria-modal="true"], [role="dialog"], [role="menu"], .turn-nav-card, [aria-haspopup][aria-expanded="true"]';
export function hasOpenOverlay(root: ParentNode = document): boolean {
  return [...root.querySelectorAll(OVERLAYS)].some(element => element.getClientRects().length > 0);
}

/** True when a top-layer modal dialog is open, so background popovers and drawers yield Escape to it. */
const MODALS = 'dialog[open], [aria-modal="true"]';
export function hasOpenModal(root: ParentNode = document): boolean {
  return root.querySelector(MODALS) !== null;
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
        return 'take-back';
      }
      if (event.key === 'Escape') {
        if (!options.escape || composing || event.isComposing || event.keyCode === 229) return 'native';
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return 'native';
        // Escape may also have just closed an IME candidate window.
        return event.repeat || now() - compositionEndedAt < 80 ? 'ignore' : 'interrupt';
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
      if (options.ctrlEnter && (event.ctrlKey || event.metaKey)) return event.repeat ? 'ignore' : 'send-all';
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

/**
 * Legacy AppKit / WebKit arrow-key control and Private Use Area code points that
 * macOS WKWebView can insert when an arrow key hits an input boundary (e.g. U+001D
 * on ArrowRight at end of input).
 * - U+001C..U+001F: ASCII FS/GS/RS/US (legacy macOS arrow codes)
 * - U+F700..U+F703: Apple NSUp/Down/Left/RightArrowFunctionKey PUA codes
 */
export const STRAY_ARROW_CONTROL_CHAR_REGEX = /[\u001c-\u001f\uf700-\uf703]/;
const STRAY_ARROW_CONTROL_CHAR_GLOBAL_REGEX = /[\u001c-\u001f\uf700-\uf703]+/g;
const STRAY_ARROW_CONTROL_ONLY_REGEX = /^[\u001c-\u001f\uf700-\uf703]+$/;

/**
 * Returns true only for `insertText` events whose entire payload consists of stray
 * macOS arrow-key control/PUA characters. Never matches IME composition, paste, or
 * normal text (including whitespace, newlines, or tabs).
 */
export function isStrayArrowControlInsert(
  inputType: string | null | undefined,
  data: string | null | undefined,
): boolean {
  return (
    inputType === 'insertText' &&
    typeof data === 'string' &&
    data.length > 0 &&
    STRAY_ARROW_CONTROL_ONLY_REGEX.test(data)
  );
}

/** Returns true when `text` contains any stray macOS arrow-key control/PUA character. */
export function hasStrayArrowControlChars(text: string): boolean {
  return STRAY_ARROW_CONTROL_CHAR_REGEX.test(text);
}

/** Strips stray macOS arrow-key control/PUA characters from `text`. */
export function stripStrayArrowControlChars(text: string): string {
  return STRAY_ARROW_CONTROL_CHAR_REGEX.test(text)
    ? text.replace(STRAY_ARROW_CONTROL_CHAR_GLOBAL_REGEX, '')
    : text;
}

/**
 * Strips stray macOS arrow-key control/PUA characters from `text` while remapping a
 * UTF-16 caret/selection `offset` so the caret remains at its logical position instead
 * of collapsing back to 0.
 */
export function stripStrayCharsWithOffset(
  text: string,
  offset: number,
): { text: string; offset: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  if (!STRAY_ARROW_CONTROL_CHAR_REGEX.test(text)) {
    return { text, offset: clamped };
  }
  const before = stripStrayArrowControlChars(text.slice(0, clamped));
  const after = stripStrayArrowControlChars(text.slice(clamped));
  return { text: before + after, offset: before.length };
}

/**
 * Strips stray macOS arrow-key control/PUA characters from `text` and remaps a
 * selection range (`start`, `end`) without resetting caret position.
 */
export function stripStrayCharsWithSelection(
  text: string,
  start: number | null,
  end: number | null,
): { text: string; start: number | null; end: number | null; changed: boolean } {
  if (!STRAY_ARROW_CONTROL_CHAR_REGEX.test(text)) {
    return { text, start, end, changed: false };
  }
  const cleanedStart = typeof start === 'number' ? stripStrayCharsWithOffset(text, start) : null;
  const cleanedEnd = typeof end === 'number' ? stripStrayCharsWithOffset(text, end) : null;
  const cleanedText =
    cleanedStart?.text ?? cleanedEnd?.text ?? stripStrayArrowControlChars(text);
  return {
    text: cleanedText,
    start: cleanedStart ? cleanedStart.offset : start,
    end: cleanedEnd ? cleanedEnd.offset : end,
    changed: true,
  };
}
