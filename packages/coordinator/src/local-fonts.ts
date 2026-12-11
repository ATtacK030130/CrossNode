import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { isValidLocalFontFamily } from './preferences.ts';

const execFileAsync = promisify(execFile);

export type LocalFontSource = 'macos' | 'windows' | 'linux' | 'unavailable';

export interface LocalFontsResult {
  fonts: string[];
  source: LocalFontSource;
  cached: boolean;
}

export type LocalFontExecFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; windowsHide: boolean; encoding: 'utf8' },
) => Promise<{ stdout: string; stderr: string }>;

export interface LocalFontDiscoveryDeps {
  platform?: NodeJS.Platform;
  exec?: LocalFontExecFn;
  now?: () => number;
  ttlMs?: number;
}

export const LOCAL_FONTS_CACHE_TTL_MS = 5 * 60 * 1000;
export const LOCAL_FONTS_EXEC_TIMEOUT_MS = 5_000;
export const LOCAL_FONTS_MAX_BUFFER_BYTES = 1024 * 1024;
export const LOCAL_FONTS_MAX_ITEMS = 2000;

const MACOS_FONTS_SCRIPT =
  'ObjC.import("AppKit"); JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))';
// Force UTF-8 stdout: under a GBK/CP936 console, CJK family names (等线, 微软雅黑, ...) would
// otherwise decode as U+FFFD and get saved as a font that does not exist.
export const WINDOWS_FONTS_SCRIPT =
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding; Add-Type -AssemblyName System.Drawing; [System.Drawing.Text.InstalledFontCollection]::new().Families | ForEach-Object { $_.Name } | Sort-Object -Unique | ConvertTo-Json -Compress';

export function normalizeDiscoveredFonts(rawNames: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const fonts: string[] = [];
  for (const raw of rawNames) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('.')) continue;
    if (!isValidLocalFontFamily(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    fonts.push(trimmed);
  }
  fonts.sort((a, b) => a.localeCompare(b));
  return fonts.slice(0, LOCAL_FONTS_MAX_ITEMS);
}

export function parseMacOsFontsOutput(stdout: string): string[] {
  const parsed: unknown = JSON.parse(stdout.trim());
  if (!Array.isArray(parsed)) {
    throw new Error('Unexpected macOS font list output.');
  }
  return normalizeDiscoveredFonts(parsed);
}

export function parseWindowsFontsOutput(stdout: string): string[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  if (parsed === null) return [];
  if (typeof parsed === 'string') return normalizeDiscoveredFonts([parsed]);
  if (!Array.isArray(parsed)) {
    throw new Error('Unexpected Windows font list output.');
  }
  return normalizeDiscoveredFonts(parsed);
}

export function parseLinuxFontsOutput(stdout: string): string[] {
  const rawNames: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    for (const part of line.split(',')) {
      rawNames.push(part);
    }
  }
  return normalizeDiscoveredFonts(rawNames);
}

const defaultExec: LocalFontExecFn = async (file, args, options) => {
  const result = await execFileAsync(file, [...args], options);
  return {
    stdout: typeof result.stdout === 'string' ? result.stdout : String(result.stdout ?? ''),
    stderr: typeof result.stderr === 'string' ? result.stderr : String(result.stderr ?? ''),
  };
};

export function createLocalFontDiscovery(deps: LocalFontDiscoveryDeps = {}) {
  const platform = deps.platform ?? process.platform;
  const exec = deps.exec ?? defaultExec;
  const now = deps.now ?? (() => Date.now());
  const ttlMs = deps.ttlMs ?? LOCAL_FONTS_CACHE_TTL_MS;

  let cachedEntry: {
    fonts: string[];
    source: Exclude<LocalFontSource, 'unavailable'>;
    expiresAt: number;
  } | null = null;

  async function scan(): Promise<{ fonts: string[]; source: LocalFontSource }> {
    const execOptions = {
      timeout: LOCAL_FONTS_EXEC_TIMEOUT_MS,
      maxBuffer: LOCAL_FONTS_MAX_BUFFER_BYTES,
      windowsHide: true,
      encoding: 'utf8' as const,
    };

    try {
      if (platform === 'darwin') {
        const { stdout } = await exec(
          '/usr/bin/osascript',
          ['-l', 'JavaScript', '-e', MACOS_FONTS_SCRIPT],
          execOptions,
        );
        return { fonts: parseMacOsFontsOutput(stdout), source: 'macos' };
      }
      if (platform === 'win32') {
        const powershell = path.win32.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        );
        const { stdout } = await exec(
          powershell,
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_FONTS_SCRIPT],
          execOptions,
        );
        return { fonts: parseWindowsFontsOutput(stdout), source: 'windows' };
      }
      if (platform === 'linux') {
        const { stdout } = await exec('fc-list', [':', 'family'], execOptions);
        return { fonts: parseLinuxFontsOutput(stdout), source: 'linux' };
      }
    } catch {
      return { fonts: [], source: 'unavailable' };
    }

    return { fonts: [], source: 'unavailable' };
  }

  return {
    async list(options: { refresh?: boolean } = {}): Promise<LocalFontsResult> {
      const currentTime = now();
      if (!options.refresh && cachedEntry && currentTime < cachedEntry.expiresAt) {
        return {
          fonts: [...cachedEntry.fonts],
          source: cachedEntry.source,
          cached: true,
        };
      }
      const scanned = await scan();
      if (scanned.source === 'unavailable') {
        if (options.refresh) {
          cachedEntry = null;
        }
        return {
          fonts: [],
          source: 'unavailable',
          cached: false,
        };
      }
      cachedEntry = {
        fonts: scanned.fonts,
        source: scanned.source,
        expiresAt: currentTime + ttlMs,
      };
      return {
        fonts: [...scanned.fonts],
        source: scanned.source,
        cached: false,
      };
    },
  };
}

const defaultLocalFontDiscovery = createLocalFontDiscovery();

export async function listLocalFonts(
  options: { refresh?: boolean } = {},
): Promise<LocalFontsResult> {
  return defaultLocalFontDiscovery.list(options);
}
