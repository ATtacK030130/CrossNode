(() => {
  if (window.top !== window || !window.__TAURI_INTERNALS__?.invoke) return;
  const invoke = (command, extra = {}) =>
    window.__TAURI_INTERNALS__.invoke('plugin:window|' + command, { label: 'main', ...extra });

  function attach() {
    if (document.getElementById('crossnode-window-resize-corner')) return;
    const corner = document.createElement('div');
    corner.id = 'crossnode-window-resize-corner';
    corner.setAttribute('aria-hidden', 'true');
    corner.title = '拖动调整窗口大小';
    // Windows' invisible resize border sits outside the visible rounded frame.
    // This CSS-pixel inset follows WebView DPI and hands dragging back to the OS.
    // Assign CSSOM properties directly: the Owner page disallows inline stylesheets.
    Object.assign(corner.style, {
      all: 'initial',
      position: 'fixed',
      right: '0px',
      bottom: '0px',
      width: '12px',
      height: '12px',
      zIndex: '2147483647',
      cursor: 'nwse-resize',
      clipPath: 'polygon(100% 0, 100% 100%, 0 100%)',
      userSelect: 'none',
      touchAction: 'none',
      display: 'none',
    });
    document.documentElement.appendChild(corner);
    let revision = 0;
    let resizable = false;
    let pressed = null;
    let stateRead;
    const clearPress = () => { pressed = null; };
    const canResize = async () => {
      const [maximized, fullscreen, enabled] = await Promise.all([
        invoke('is_maximized'), invoke('is_fullscreen'), invoke('is_resizable'),
      ]);
      return maximized === false && fullscreen === false && enabled === true;
    };
    function refresh() {
      const current = ++revision;
      resizable = false;
      corner.style.display = 'none';
      clearPress();
      // Keep only the newest observation after rapid resize/restore transitions.
      stateRead = canResize().then((enabled) => {
        if (current !== revision) return;
        resizable = enabled;
        corner.style.display = enabled ? 'block' : 'none';
      }).catch(() => {});
      return stateRead;
    }
    corner.addEventListener('pointerdown', async (event) => {
      if (!event.isTrusted || event.button !== 0 || !event.isPrimary ||
          event.pointerType !== 'mouse' || !resizable) return;
      event.preventDefault();
      event.stopPropagation();
      const pointer = { id: event.pointerId, revision };
      pressed = pointer;
      try {
        // Recheck before entering the native sizing loop; a maximize can race the click.
        if (!await canResize() || pressed !== pointer || pointer.revision !== revision) return;
        await invoke('start_resize_dragging', { value: 'SouthEast' });
      } catch {
        // A failed or missing desktop bridge leaves the OS border usable.
      } finally {
        if (pressed === pointer) clearPress();
      }
    });
    window.addEventListener('pointerup', clearPress, true);
    window.addEventListener('pointercancel', clearPress, true);
    window.addEventListener('blur', clearPress);
    window.addEventListener('resize', refresh);
    window.addEventListener('focus', refresh);
    void refresh();
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', attach, { once: true });
  else attach();
})();
