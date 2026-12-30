import os from 'node:os';
import path from 'node:path';

/**
 * Resolves Crossnode's private application data directory across Windows, macOS, and Linux.
 */
export function applicationDataDirectory(options = {}) {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? process.env;
  const home = options.home ?? os.homedir();
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'win32') {
    const local = environment.LOCALAPPDATA;
    if (!local && options.requireWindowsLocalAppData) {
      throw new Error('LOCALAPPDATA is required for installed workbench storage.');
    }
    return paths.join(local ?? home, 'CrossnodeWorkstation');
  }
  if (platform === 'darwin') {
    return paths.join(home, 'Library', 'Application Support', 'CrossnodeWorkstation');
  }
  if (platform === 'linux') {
    const xdg = environment.XDG_DATA_HOME?.trim();
    if (xdg && paths.isAbsolute(xdg)) {
      return paths.join(xdg, 'CrossnodeWorkstation');
    }
    return paths.join(home, '.local', 'share', 'CrossnodeWorkstation');
  }
  return paths.join(home, 'CrossnodeWorkstation');
}

/**
 * True when `target` is equal to `root` or located strictly underneath `root`.
 */
export function insidePath(root, target, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path;
  const resolvedRoot = platform === 'win32' ? p.resolve(root).toLowerCase() : p.resolve(root);
  const resolvedTarget = platform === 'win32' ? p.resolve(target).toLowerCase() : p.resolve(target);
  const relative = p.relative(resolvedRoot, resolvedTarget);
  return (
    relative === '' ||
    (!relative.startsWith('..' + p.sep) && relative !== '..' && !p.isAbsolute(relative))
  );
}
