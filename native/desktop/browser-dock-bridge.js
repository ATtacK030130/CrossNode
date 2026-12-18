(() => {
  if (window.top !== window || !window.__TAURI_INTERNALS__?.invoke) return;
  const windowLabel = __CROSSNODE_WINDOW_LABEL__;
  const invoke = (command, args = {}) => window.__TAURI_INTERNALS__.invoke(command, args);
  let queue = Promise.resolve();
  const serial = (action) => {
    const task = queue.then(action);
    queue = task.catch(() => {});
    return task;
  };
  const dock = windowLabel === 'main'
    ? {
        windowLabel,
        setBrowserDock: (request) => serial(() => invoke('set_browser_dock', { request })),
        getBrowserDock: () => invoke('get_browser_dock'),
      }
    : { windowLabel, closeBrowserViewer: () => serial(() => invoke('close_browser_viewer')) };
  Object.defineProperty(window, '__crossnodeBrowserDock', {
    value: Object.freeze({
      ...dock, nativeBrowser: true,
      setBrowserView: (request) => serial(() => invoke('set_browser_view', { request })),
      releaseBrowserView: (request) => serial(() => invoke('release_browser_view', { request })),
      focusBrowserView: (request) => serial(() => invoke('focus_browser_view', { request })),
    }), writable: false, configurable: false,
  });
})();
