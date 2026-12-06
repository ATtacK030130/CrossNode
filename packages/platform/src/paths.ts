import os from 'node:os';
import path from 'node:path';

export type PlatformPathOptions = {
  platform?: NodeJS.Platform;
  home?: string;
  environment?: NodeJS.ProcessEnv;
  requireWindowsLocalAppData?: boolean;
};

/** Private application state; never a resource directory inside the installed app. */
export function applicationDataDirectory(options: PlatformPathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? process.env;
  const home = options.home ?? os.homedir();
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'win32') {
    const local = environment.LOCALAPPDATA;
    if (!local && options.requireWindowsLocalAppData)
      throw new Error('LOCALAPPDATA is required for installed workbench storage.');
    return paths.join(local ?? home, 'CrossnodeWorkstation');
  }
  if (platform === 'darwin') return paths.join(home, 'Library', 'Application Support', 'CrossnodeWorkstation');
  // Retain the pre-existing non-Windows development location.
  return paths.join(home, 'CrossnodeWorkstation');
}
