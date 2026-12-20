(() => {
  if (window.top !== window) return;
  const invoke = (name, args) => args === undefined
    ? window.__TAURI_INTERNALS__.invoke('update_' + name)
    : window.__TAURI_INTERNALS__.invoke('update_' + name, args);
  Object.defineProperty(window, 'crossnodeUpdates', { value: Object.freeze({
    status: () => invoke('status'), check: () => invoke('check'),
    download: () => invoke('download'), install: () => invoke('install'), cancel: () => invoke('cancel'), restart: () => invoke('restart'),
    revealCheckpoint: (checkpointId) => invoke('reveal_checkpoint', { checkpointId }),
    listOrphanCheckpoints: () => invoke('list_orphans'),
  }), writable: false, configurable: false });
  const internals = window.__TAURI_INTERNALS__;
  const callback = internals.transformCallback(event => {
    window.dispatchEvent(new CustomEvent('crossnode:update', { detail: event.payload }));
  });
  internals.invoke('plugin:event|listen', { event: 'crossnode:update', target: { kind: 'Webview', label: 'main' }, handler: callback }).catch(() => {});
})();
