type ComposerKey = {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

/** An IME's candidate-confirming Enter must never submit the chat. */
export function createComposerKeys(now = () => performance.now()) {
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
    keyDown(event: ComposerKey): "native" | "ignore" | "send" {
      if (event.key !== "Enter") return "native";
      if (composing || event.isComposing || event.keyCode === 229) return "native";
      // Some engines dispatch compositionend before the Enter that confirmed it.
      // Keyup clears this guard, so the user's next Enter sends immediately.
      if (now() - compositionEndedAt < 80) return "ignore";
      if (event.shiftKey || event.altKey) return "native";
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
