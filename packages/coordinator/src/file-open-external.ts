import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fail } from '../../contracts/src/index.ts';
import type { Files } from '../../p0-host/src/files.ts';
import { resolveOwnerFilePath } from './file-preview-read.ts';

export type ExternalAction = 'default' | 'reveal' | 'editor';
type Editor = { id: 'vscode' | 'cursor'; label: string; executable: string };

/**
 * "Open with the default app" must not become "run this file": scripts, installers,
 * shortcuts and anything that Windows, macOS or a shell would execute are refused.
 */
const RUNNABLE = /\.(exe|com|bat|cmd|ps1|psm1|psd1|ps1xml|vbs|vbe|js|jse|mjs|cjs|wsf|wsh|ws|msi|msp|mst|lnk|url|scr|hta|cpl|reg|pif|jar|py|pyw|pyz|pyc|rb|pl|php|sh|bash|zsh|fish|command|tool|app|pkg|dmg|scf|inf|appref-ms|application|gadget|msc|appx|msix|appxbundle|msixbundle|appinstaller|website|settingcontent-ms|library-ms|search-ms|diagcab|xll|xlam|ppam|chm|desktop|run|bin|elf|so|dll|sys|drv|ocx|workflow|scpt|applescript|terminal)$/i;

export function opensAsProgram(filePath: string) {
  const name = filePath.split(/[\\/]/).pop() ?? filePath;
  return RUNNABLE.test(name) || !/\.[^.]+$/.test(name);
}

function which(name: string) {
  return new Promise<string | null>((resolve) => {
    execFile(process.platform === 'win32' ? 'where.exe' : 'which', [name], { windowsHide: true, timeout: 4000 },
      (error, stdout) => resolve(error ? null : stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? null));
  });
}

/** On Windows the PATH entry is a .cmd launcher; start the editor's own executable instead of a shell. */
async function windowsEditor(launcher: string, exe: string) {
  let directory = path.dirname(launcher);
  for (let depth = 0; depth < 5; depth++) {
    const candidate = path.join(directory, exe);
    if (await fs.stat(candidate).then(stat => stat.isFile(), () => false)) return candidate;
    directory = path.dirname(directory);
  }
  return null;
}

let editorLookup: Promise<Editor | null> | null = null;
export function findEditor() {
  editorLookup ??= (async () => {
    for (const [id, command, label, exe] of [
      ['vscode', 'code', 'VS Code', 'Code.exe'],
      ['cursor', 'cursor', 'Cursor', 'Cursor.exe'],
    ] as const) {
      const launcher = await which(command);
      if (!launcher) continue;
      const executable = process.platform === 'win32' ? await windowsEditor(launcher, exe) : launcher;
      if (executable) return { id, label, executable };
    }
    return null;
  })();
  return editorLookup;
}

export async function externalCapabilities() {
  const editor = await findEditor();
  return {
    platform: process.platform,
    default_app: ['win32', 'darwin', 'linux'].includes(process.platform),
    reveal: ['win32', 'darwin', 'linux'].includes(process.platform),
    editor: editor ? { id: editor.id, label: editor.label } : null,
  };
}

function launch(executable: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: false, shell: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** Opens a local file (or the project/worktree root directory when input is '.') on this machine. Nothing is executed through a shell. */
export async function openProjectFileExternally(
  files: Files,
  input: string,
  action: ExternalAction,
  line?: number,
) {
  const platform = process.platform;
  if (input.trim() === '.') {
    const dir = files.root;
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory()) fail('PATH_UNSUPPORTED', 'Workspace directory is unavailable.');
    if (action === 'editor') {
      const editor = await findEditor();
      if (!editor) fail('NOT_FOUND', 'No supported code editor (VS Code or Cursor) was found on this computer.');
      await launch(editor.executable, [dir]);
      return { opened: true, path: '.', action, editor: editor.label };
    }
    if (platform === 'win32') {
      await launch(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'), [dir]);
    } else if (platform === 'darwin') {
      await launch('/usr/bin/open', [dir]);
    } else if (platform === 'linux') {
      await launch('xdg-open', [dir]);
    } else fail('PATH_UNSUPPORTED', 'Opening folders is not supported on this platform.');
    return { opened: true, path: '.', action, editor: null };
  }
  const resolved = await resolveOwnerFilePath(files.root, input);
  const { filename, displayPath } = resolved;
  const stat = await fs.stat(filename);
  if (!stat.isFile()) fail('PATH_UNSUPPORTED', 'Only regular files can be opened.');
  const externalFlag = resolved.external ? ({ external: true as const }) : {};
  if (action === 'editor') {
    const editor = await findEditor();
    if (!editor) fail('NOT_FOUND', 'No supported code editor (VS Code or Cursor) was found on this computer.');
    await launch(editor.executable, ['--goto', filename + (line ? ':' + line : '')]);
    return { opened: true, path: displayPath, action, editor: editor.label, ...externalFlag };
  }
  if (action === 'default' && opensAsProgram(displayPath))
    fail('PATH_UNSUPPORTED', 'This file type could run as a program, so it is not opened with the default app. Open it in an editor or show it in its folder instead.');
  if (platform === 'win32') {
    // explorer.exe never runs its argument as a command line; /select highlights the file.
    await launch(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'),
      action === 'reveal' ? ['/select,' + filename] : [filename]);
  } else if (platform === 'darwin') {
    await launch('/usr/bin/open', action === 'reveal' ? ['-R', filename] : [filename]);
  } else if (platform === 'linux') {
    await launch('xdg-open', [action === 'reveal' ? path.dirname(filename) : filename]);
  } else fail('PATH_UNSUPPORTED', 'Opening files is not supported on this platform.');
  return { opened: true, path: displayPath, action, editor: null, ...externalFlag };
}
