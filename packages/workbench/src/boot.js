// Runs before the first paint of index.html (script-src 'self' rules out inline code).
// It only applies page-local appearance to <html>, so the static boot shell already has
// the saved theme, light palette and sidebar state. app.tsx applies the same values again.
(() => {
  const root = document.documentElement;
  const read = (key) => {
    try { return localStorage.getItem(key); } catch { return null; }
  };
  const parsed = (key) => {
    try { return JSON.parse(read(key) ?? 'null'); } catch { return null; }
  };
  const theme = parsed('crossnode.theme');
  root.dataset.theme = theme === 'light' || theme === 'dark' ? theme : 'auto';
  root.dataset.lightPalette = parsed('crossnode.lightPalette') === 'classic' ? 'classic' : 'ivory';
  if (read('crossnode.sidebar.open.v1') === 'false') root.dataset.bootRail = 'closed';
  // The detached browser window has no sidebar or titlebar to stand in for.
  if (/^#\/?browser-dock\//.test(location.hash)) root.dataset.bootShell = 'off';
  // Same clock and periods as native/desktop/starting.js and ui-boot-stage.tsx.
  const now = Date.now();
  root.style.setProperty('--boot-phase', `-${now % 1900}ms`);
  root.style.setProperty('--boot-glide-phase', `-${now % 1550}ms`);

  // The desktop window has no system caption. Until AppTitlebar mounts, the boot shell's
  // own titlebar moves and closes the window, even if the workbench script fails to load.
  const controls = globalThis.crossnodeDesktop?.windowControls;
  if (!controls) return;
  root.dataset.bootControls = 'true';
  if (innerWidth >= screen.availWidth - 1) root.dataset.bootMaximized = 'true';
  const run = (action) => { void Promise.resolve(controls[action]()).catch(() => {}); };
  const actions = { minimize: 'minimize', maximize: 'toggleMaximize', close: 'close' };
  const button = (target) => target.closest?.('.boot-controls .win-ctrl');
  document.addEventListener('click', (event) => {
    const action = actions[button(event.target)?.dataset.action];
    if (action) run(action);
  });
  document.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !event.target.closest?.('.boot-titlebar') || button(event.target)) return;
    if (event.detail === 2) run('toggleMaximize');
    else if (event.detail === 1) run('startDragging');
  });
})();
