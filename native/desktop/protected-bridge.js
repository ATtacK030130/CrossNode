(() => {
  'use strict';
  // The page's own menus still open; they stop offering the browser's menu and shortcuts.
  window.__crossnodeProtected = true;
  const isEditable = (target) => {
    if (!target || !(target instanceof Element)) return false;
    if (target.closest('input, textarea, [contenteditable="true"], .xterm')) return true;
    return false;
  };
  const isMedia = (target) => {
    if (!target || !(target instanceof Element)) return false;
    return Boolean(target.closest('img, video, audio, canvas, svg'));
  };
  // Block inspection / view-source / save-page shortcuts while keeping normal editing shortcuts.
  window.addEventListener(
    'keydown',
    (event) => {
      const key = String(event.key || '').toLowerCase();
      const mod = event.ctrlKey || event.metaKey;
      const devCombo =
        key === 'f12' ||
        (mod && event.shiftKey && (key === 'i' || key === 'j' || key === 'c')) ||
        (event.metaKey && event.altKey && (key === 'i' || key === 'j' || key === 'u')) ||
        (mod && !event.shiftKey && !event.altKey && (key === 'u' || key === 's'));
      if (devCombo) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
  // Suppress default browser context menu (Inspect / Save Video As / View Source)
  // outside explicit editable inputs or text selections.
  window.addEventListener(
    'contextmenu',
    (event) => {
      if (isMedia(event.target) || !isEditable(event.target)) {
        event.preventDefault();
      }
    },
    true,
  );
  // Prevent dragging built-in media files out of the webview.
  window.addEventListener(
    'dragstart',
    (event) => {
      if (isMedia(event.target)) {
        event.preventDefault();
      }
    },
    true,
  );
})();
