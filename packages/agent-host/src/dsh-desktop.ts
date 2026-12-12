import * as fs from 'node:fs/promises';
import path from 'node:path';
import { readBoundedRegularText } from './bounded-regular-text.ts';

export const DSH_DESKTOP_LAUNCHER = path.join(
  'Contents',
  'Resources',
  'runtime',
  'cli',
  'bin',
  'dsh',
);

export const DSH_DESKTOP_GUI = path.join('Contents', 'MacOS', 'DeepSeek Harness');
export const DSH_DESKTOP_BUNDLE = 'crossnode-dsh-desktop.mjs';
export const DSH_DESKTOP_RESULT = 'crossnode-dsh-desktop:';

export interface DshDesktopLauncher {
  root: string;
  executable: string;
  electron: string;
  archive: string;
  installAnchor: string;
  version?: string;
}

/** Recognize the official desktop command without executing its shell or Electron. */
export async function resolveDshDesktopLauncher(
  filename: string,
  platform = process.platform,
): Promise<DshDesktopLauncher | null> {
  if (platform !== 'darwin' || !path.isAbsolute(filename) || path.basename(filename) !== 'dsh')
    return null;
  try {
    const executable = await fs.realpath(filename);
    if (!executable.endsWith(path.sep + DSH_DESKTOP_LAUNCHER)) return null;
    const root = executable.slice(0, -(DSH_DESKTOP_LAUNCHER.length + 1));
    if (!/\.app$/i.test(root)) return null;
    const info = path.join(root, 'Contents', 'Info.plist');
    const electron = path.join(root, DSH_DESKTOP_GUI);
    const archive = path.join(root, 'Contents', 'Resources', 'app.asar');
    const [plist, launcher, electronStat, archiveStat] = await Promise.all([
      readBoundedRegularText(info, 262144, { rejectSymlinks: true }),
      readBoundedRegularText(executable, 65536, { rejectSymlinks: true, requireExecutable: true }),
      fs.lstat(electron),
      fs.lstat(archive),
    ]);
    if (
      !plist ||
      !launcher ||
      !/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*com\.deepseek\.dsh\s*<\/string>/.test(
        plist,
      ) ||
      !/^[ \t]*(?:export[ \t]+)?ELECTRON_RUN_AS_NODE=(?:1|'1'|"1")(?:[ \t]|$)/m.test(launcher) ||
      !/^[ \t]*(?:ELECTRON_RUN_AS_NODE=(?:1|'1'|"1")[ \t]+)?exec[ \t]+[^\r\n]*\/app\.asar\/dsh\/node_modules\/@deepseek-ai\/dsh-desktop-host\/lib\/cli\.js['"]?(?=[ \t]|$)/m.test(
        launcher,
      ) ||
      !electronStat.isFile() ||
      !(electronStat.mode & 0o111) ||
      !archiveStat.isFile()
    )
      return null;
    const version =
      /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\s*<\/string>/.exec(
        plist,
      )?.[1];
    const installAnchor = path.join(
      archive,
      'dsh',
      'node_modules',
      '@deepseek-ai',
      'dsh',
      'package.json',
    );
    return { root, executable, electron, archive, installAnchor, version };
  } catch {
    return null;
  }
}
