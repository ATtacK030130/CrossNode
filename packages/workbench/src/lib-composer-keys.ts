type ComposerKey = {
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
 * `send` is the plain Enter, `alt-send` the Alt+Enter alternate delivery mode, and `edit-last`
 * an offer to pull the last queued message back into the box. Callers that do not opt in keep
 * the old behaviour: Alt+Enter stays a newline and ArrowUp stays a caret move.
 */
export type ComposerKeyAction = 'native' | 'ignore' | 'send' | 'alt-send' | 'edit-last';

export interface ComposerKeysOptions {
  /** Alt+Enter triggers the alternate send mode instead of inserting a newline. */
  altEnter?: boolean;
  /** A plain ArrowUp offers to edit the last queued message. */
  arrowUp?: boolean;
}

/** An IME's candidate-confirming Enter must never submit the chat. */
export function createComposerKeys(now = () => performance.now(), options: ComposerKeysOptions = {}) {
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
      if (event.key === "ArrowUp") {
        // Only an unmodified ArrowUp reaches back for the queue; everything else still moves the caret.
        if (!options.arrowUp) return "native";
        if (composing || event.isComposing || event.keyCode === 229) return "native";
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return "native";
        return "edit-last";
      }
      if (event.key !== "Enter") return "native";
      if (composing || event.isComposing || event.keyCode === 229) return "native";
      // Some engines dispatch compositionend before the Enter that confirmed it.
      // Keyup clears this guard, so the user's next Enter sends immediately.
      if (now() - compositionEndedAt < 80) return "ignore";
      // Shift+Enter always inserts a newline.
      if (event.shiftKey) return "native";
      if (event.altKey) {
        if (!options.altEnter) return "native";
        return event.repeat ? "ignore" : "alt-send";
      }
      return event.repeat ? "ignore" : "send";
    },
    keyUp(event: Pick<ComposerKey, "key">) {
      if (event.key === "Enter" && !composing) compositionEndedAt = -Infinity;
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
