import * as fs from 'node:fs/promises';
import path from 'node:path';

/** Read-only startup gate shared by the installed Host and its companion service. */
export async function assertInstalledUpdateComplete(environment: NodeJS.ProcessEnv = process.env) {
  if (environment.CROSSNODE_PACKAGED !== '1') return;
  const directory = environment.CROSSNODE_INSTALLED_DATA || (environment.LOCALAPPDATA
    ? path.join(environment.LOCALAPPDATA, 'CrossnodeWorkstation', 'installed', 'stable') : undefined);
  if (!directory || !path.isAbsolute(directory))
    throw Object.assign(new Error('Installed Crossnode requires an absolute local data directory.'), { code: 'UPDATE_DATA_DIRECTORY_REQUIRED' });
  // Any marker (including an invalid or linked one) means the file switch is not confirmed.
  const pending = await fs.lstat(path.join(directory + '.control', '.installing')).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  if (pending) throw Object.assign(new Error('Crossnode installation is incomplete. Run the installer again to repair it before starting. Your conversations remain in their original data directory.'), { code: 'UPDATE_INSTALL_INCOMPLETE' });
}
