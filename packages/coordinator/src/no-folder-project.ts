import os from 'node:os';
import path from 'node:path';

/**
 * Conversations always live in a project. "No folder" is the project used when the owner
 * starts one without choosing a folder. Its folder is `~/Crossnode/No folder` on every
 * platform (C:\Users\<name>\... on Windows, /Users/<name>/... on macOS): easy to find,
 * writable, and never inside the installed app, which updates replace and uninstalls remove.
 */
export const NO_FOLDER_NAME = 'No folder';
export const NO_FOLDER_PROJECT_ID = 'no-folder';

export function defaultNoFolderRoot(home = os.homedir()) {
  return path.join(home, 'Crossnode', NO_FOLDER_NAME);
}
