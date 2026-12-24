/**
 * A way back in when a plugin breaks the page. Kept free of other imports: the last-resort error
 * page uses it too.
 */
const BOOT = 'crossnode.plugins.boot';
const OFF = 'crossnode.plugins.off';
const SETTLE_MS = 5000;

function get(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function set(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* Storage is off. */ }
}

let running = false;
/** Whether this page has started plugin code. */
export const pluginsRunning = () => running;
/** Plugin code stays out of the page until `resumePlugins`. host.mjs is not affected. */
export const pluginsPaused = () => get(OFF) === '1';
export function pausePlugins() { set(OFF, '1'); set(BOOT, null); }
export function resumePlugins() { set(OFF, null); set(BOOT, null); }

/**
 * Call right before plugin code first runs. A page that freezes never reaches the timer, so its
 * mark stays behind; after two such starts in a row plugins pause and the page opens without them.
 */
export function beginPlugins(): boolean {
  if (pluginsPaused()) return false;
  const unfinished = Number(get(BOOT)) || 0;
  if (unfinished >= 2) { pausePlugins(); return false; }
  set(BOOT, String(unfinished + 1));
  running = true;
  const settled = () => set(BOOT, null);
  setTimeout(settled, SETTLE_MS);
  window.addEventListener('pagehide', settled, { once: true });
  return true;
}
