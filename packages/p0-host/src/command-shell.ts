import * as fs from 'node:fs/promises';
import path from 'node:path';

type HasFile = (filename: string) => Promise<boolean>;
const hasFile: HasFile = filename => fs.stat(filename).then(stat => stat.isFile(), () => false);
export function environmentValue(env: NodeJS.ProcessEnv, name: string) {
  return Object.entries(env).find(([key]) => key.toUpperCase() === name.toUpperCase())?.[1];
}

/** Prefer a standard installation, then absolute PATH entries. Never search cwd. */
export async function findPowerShell7(env: NodeJS.ProcessEnv = process.env, exists: HasFile = hasFile) {
  const candidates = [
    path.win32.join(environmentValue(env, 'PROGRAMFILES') ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    ...(environmentValue(env, 'PATH') ?? '').split(';').map(directory => directory.trim().replace(/^"|"$/g, ''))
      .filter(directory => path.win32.isAbsolute(directory))
      .map(directory => path.win32.join(directory, 'pwsh.exe')),
  ];
  for (const filename of [...new Set(candidates)]) if (await exists(filename)) return filename;
  return null;
}

export async function commandShell(options: {
  platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; hasFile?: HasFile;
} = {}) {
  if ((options.platform ?? process.platform) !== 'win32')
    return { executable: '/bin/sh', args_prefix: ['-lc'], kind: 'sh' as const };
  const env = options.env ?? process.env;
  const pwsh = await findPowerShell7(env, options.hasFile);
  return {
    executable: pwsh ?? path.win32.join(environmentValue(env, 'SYSTEMROOT') ?? 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args_prefix: ['-NoProfile', '-NonInteractive', '-Command'],
    kind: pwsh ? 'pwsh' as const : 'powershell' as const,
  };
}
