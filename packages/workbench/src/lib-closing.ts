let closing = Boolean((globalThis as { __crossnodeClosing?: boolean }).__crossnodeClosing);
const listeners = new Set<() => void>();
let wired = false;

function ensureListeners() {
  if (wired) return;
  wired = true;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('crossnode:closing', markAppClosing);
    window.addEventListener('pagehide', markAppClosing);
  }
}

export function isAppClosing(): boolean {
  ensureListeners();
  return closing || Boolean((globalThis as { __crossnodeClosing?: boolean }).__crossnodeClosing);
}

export function markAppClosing(): void {
  ensureListeners();
  const root = globalThis as { __crossnodeClosing?: boolean };
  root.__crossnodeClosing = true;
  if (closing) return;
  closing = true;
  const pending = [...listeners];
  listeners.clear();
  for (const listener of pending) {
    try {
      listener();
    } catch {
      /* shutdown listeners must not block quiescence */
    }
  }
}

export function onAppClosing(listener: () => void): () => void {
  ensureListeners();
  if (isAppClosing()) {
    try {
      listener();
    } catch {
      /* ignore */
    }
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetAppClosingForTest(): void {
  closing = false;
  listeners.clear();
  delete (globalThis as { __crossnodeClosing?: boolean }).__crossnodeClosing;
}

ensureListeners();
