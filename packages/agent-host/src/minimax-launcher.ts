import path from 'node:path';
import { readBoundedRegularText } from './bounded-regular-text.ts';

export const RELEASE_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
export const LAUNCHER_TEXT_LIMIT = 65536;
export const MINIMAX_CLI_ENTRY = 'node_modules/@minimax-ai/code/cli.js';
const MINIMAX_POSIX_CLI_ENTRY = 'lib/' + MINIMAX_CLI_ENTRY;
type ReadLauncherText = (filename: string, limit: number) => Promise<string | null>;

export function expandMinimaxCmdPath(
  raw: string,
  directory: string,
  platform = process.platform,
): string {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const withSeparator = directory.endsWith(paths.sep) ? directory : directory + paths.sep;
  return paths.resolve(
    raw
      .replace(/%~dp0/gi, withSeparator)
      .replace(/%dp0%/gi, directory)
      .replace(/%CD%/gi, directory)
      .replace(/\\/g, paths.sep),
  );
}

export function minimaxCmdInvocation(line: string, directory: string, platform = process.platform) {
  const match = /^"([^"]+)"\s+"([^"]+\.(?:js|mjs|cjs))"/i.exec(line);
  return match
    ? {
        nodePath: expandMinimaxCmdPath(match[1]!, directory, platform),
        cliPath: expandMinimaxCmdPath(match[2]!, directory, platform),
      }
    : null;
}

/** Recognize the installer's bin/mcode shim without sourcing it during discovery. */
export async function minimaxScriptForPosixShim(filename: string, readText: ReadLauncherText) {
  const bin = path.posix.dirname(filename);
  if (path.posix.basename(filename) !== 'mcode' || path.posix.basename(bin) !== 'bin') return null;
  const text = await readText(filename, LAUNCHER_TEXT_LIMIT);
  if (
    !text ||
    !/<[ \t]*("?)(?:\$root|\$\{root\})\/current\1(?=[ \t\r\n)]|$)/.test(text) ||
    !/^[ \t]*exec[ \t]+(?:--[ \t]+)?("?)(?:\$root|\$\{root\})\/releases\/(?:\$release|\$\{release\})\/\.mcode-launcher\1[ \t]+"\$@"[ \t]*\r?$/m.test(
      text,
    )
  )
    return null;
  const root = path.posix.dirname(bin);
  const version = (await readText(path.posix.join(root, 'current'), 256))?.trim();
  if (!version || !RELEASE_VERSION_PATTERN.test(version)) return null;
  return path.posix.join(root, 'releases', version, MINIMAX_POSIX_CLI_ENTRY);
}

/** Resolve a versioned POSIX release cli.js back to its verified bin/mcode shim and active cli.js. */
export async function minimaxPosixShimForRelease(
  scriptPath: string,
  readText: ReadLauncherText = (filename, limit) =>
    readBoundedRegularText(filename, limit).catch(() => null),
): Promise<{ shim: string; script: string } | null> {
  if (!path.posix.isAbsolute(scriptPath)) return null;
  const script = path.posix.normalize(scriptPath);
  const entry = path.posix.normalize(MINIMAX_POSIX_CLI_ENTRY);
  if (!script.endsWith('/' + entry)) return null;
  const release = script.slice(0, -entry.length - 1);
  const releases = path.posix.dirname(release);
  if (
    path.posix.basename(releases) !== 'releases' ||
    !RELEASE_VERSION_PATTERN.test(path.posix.basename(release))
  )
    return null;
  const root = path.posix.dirname(releases);
  const shim = path.posix.join(root, 'bin', 'mcode');
  const active = await minimaxScriptForPosixShim(shim, readText);
  return active ? { shim, script: active } : null;
}

/** Resolve a versioned POSIX release cli.js back through its verified bin/mcode shim + current file. */
export async function minimaxCurrentScriptForPosixRelease(
  scriptPath: string,
  readText: ReadLauncherText = (filename, limit) =>
    readBoundedRegularText(filename, limit).catch(() => null),
): Promise<string | null> {
  return (await minimaxPosixShimForRelease(scriptPath, readText))?.script ?? null;
}

/** Follow an unpacked profile even if the installer has already removed its old release. */
export async function minimaxCurrentScriptForRelease(
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  readText: ReadLauncherText = (filename, limit) =>
    readBoundedRegularText(filename, limit).catch(() => null),
): Promise<string | null> {
  if (platform !== 'win32') return minimaxCurrentScriptForPosixRelease(scriptPath, readText);
  const paths = process.platform !== 'win32' && path.posix.isAbsolute(scriptPath) ? path.posix : path.win32;
  if (!paths.isAbsolute(scriptPath)) return null;
  const script = paths.normalize(scriptPath);
  const suffix = paths.sep + paths.normalize(MINIMAX_CLI_ENTRY);
  if (!script.toLowerCase().endsWith(suffix)) return null;
  const release = script.slice(0, -suffix.length);
  const releases = paths.dirname(release);
  if (paths.basename(releases).toLowerCase() !== 'releases' ||
      !RELEASE_VERSION_PATTERN.test(paths.basename(release))) return null;
  const version = (await readText(paths.join(paths.dirname(releases), 'current'), 256))?.trim();
  if (!version || !RELEASE_VERSION_PATTERN.test(version)) return null;
  const active = paths.join(releases, version, MINIMAX_CLI_ENTRY);
  return (await minimaxLauncherNodeForScript(active, platform, readText)) ? active : null;
}

/** Read the selected release's Node path without running either launcher. */
export async function minimaxLauncherNodeForScript(
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  readText: ReadLauncherText = (filename, limit) =>
    readBoundedRegularText(filename, limit).catch(() => null),
): Promise<string | null> {
  // Windows launcher metadata can also be inspected in a tree mounted on a POSIX host.
  const paths =
    platform === 'win32' && !(process.platform !== 'win32' && path.posix.isAbsolute(scriptPath))
      ? path.win32
      : path.posix;
  if (!paths.isAbsolute(scriptPath)) return null;
  const script = paths.normalize(scriptPath);
  const compared = platform === 'win32' ? script.toLowerCase() : script;
  const posixEntry = paths.normalize(MINIMAX_POSIX_CLI_ENTRY);
  const entry = compared.endsWith(paths.sep + posixEntry)
    ? posixEntry
    : paths.normalize(MINIMAX_CLI_ENTRY);
  if (!compared.endsWith(paths.sep + entry)) return null;
  const release = script.slice(0, -entry.length - 1);

  if (platform === 'win32') {
    const text = await readText(paths.join(release, '.mcode-launcher.cmd'), LAUNCHER_TEXT_LIMIT);
    for (const line of text?.split(/\r?\n/) ?? []) {
      const invocation = minimaxCmdInvocation(
        line.trim(),
        release,
        paths === path.win32 ? 'win32' : 'linux',
      );
      if (invocation?.cliPath.toLowerCase() === compared) return invocation.nodePath;
    }
    return null;
  }

  if (
    entry !== posixEntry ||
    paths.basename(paths.dirname(release)) !== 'releases' ||
    !RELEASE_VERSION_PATTERN.test(paths.basename(release))
  )
    return null;
  const text = await readText(paths.join(release, '.mcode-launcher'), LAUNCHER_TEXT_LIMIT);
  if (
    !text ||
    !/^[ \t]*exec[ \t]+(?:--[ \t]+)?("?)(?:\$node|\$\{node\})\1[ \t]+(?:--[\w-]+[ \t]+)*("?)(?:\$root|\$\{root\})\/lib\/node_modules\/@minimax-ai\/code\/cli\.js\2[ \t]+"\$@"[ \t]*\r?$/m.test(
      text,
    )
  )
    return null;
  const literal =
    /^[ \t]*node=(?:'((?:[^'\r\n]|'\\'')+)'|"([^"\r\n$`\\]+)"|([^\s;|&<>()$"`'\\#]+))[ \t]*\r?$/m.exec(
      text,
    );
  const node = literal?.[1]?.replaceAll("'\\''", "'") ?? literal?.[2] ?? literal?.[3];
  return node && paths.isAbsolute(node) && !/[\x00-\x1f\x7f]/.test(node) ? node : null;
}
