type TauriInternals = {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
};

function internals(): TauriInternals | null {
  return (window as Window & { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__ ?? null;
}

function browserNotification(title: string, body: string): void {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body });
    return;
  }
  if (Notification.permission === 'default') {
    void Notification.requestPermission().then((permission) => {
      if (permission === 'granted') new Notification(title, { body });
    });
  }
}

/** Native notification is best-effort: a browser preview must keep working. */
export function notifyNative(title: string, body: string): void {
  const invoke = internals()?.invoke;
  if (!invoke) {
    browserNotification(title, body);
    return;
  }
  const fallback = () =>
    invoke('plugin:notification|notify', { options: { title, body } }).catch(() =>
      browserNotification(title, body),
    );
  if (/Mac/i.test(window.navigator.platform)) {
    // Resolves when macOS accepted it, the user turned notifications off, or the first-launch
    // prompt is still open. It rejects only on a system failure or in a shell without the command.
    void invoke('macos_notify', { title, body }).catch(fallback);
  } else {
    void fallback();
  }
}

/** Local desktop timing only. Browsers and older shells need no bridge. */
export function reportStartupPhase(phase: string): void {
  if (!(window as Window & { __crossnodeCustomChrome?: boolean }).__crossnodeCustomChrome) return;
  void internals()?.invoke?.('startup_phase', { phase }).catch(() => {});
}

/** What the desktop splash should look like next time, before any page can be read. */
export function reportStartupLook(look: { lightPalette: string; railOpen: boolean; locale: string }): void {
  if (!(window as Window & { __crossnodeCustomChrome?: boolean }).__crossnodeCustomChrome) return;
  void internals()?.invoke?.('startup_look', look).catch(() => {});
}

export function setNativeTitle(title: string): void {
  void internals()?.invoke?.('plugin:window|set_title', { label: 'main', value: title }).catch(() => {});
}

/** Flash the taskbar icon while the window is not focused. */
export function requestNativeAttention(): void {
  void internals()
    ?.invoke?.('plugin:window|request_user_attention', { label: 'main', requestType: 'critical' })
    .catch(() => {});
}
