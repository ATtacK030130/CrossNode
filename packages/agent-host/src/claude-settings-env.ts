import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { NativeConfig } from './profile.ts';
import { executionHome } from './native-config.ts';

const MAX_SETTINGS_BYTES = 256 * 1024;
const MAX_ENV_VALUE_LENGTH = 2048;

export const CLAUDE_PROXY_KEY_GROUPS: ReadonlyArray<readonly [string, string]> = [
  ['HTTPS_PROXY', 'https_proxy'],
  ['HTTP_PROXY', 'http_proxy'],
  ['ALL_PROXY', 'all_proxy'],
  ['NO_PROXY', 'no_proxy'],
];

const CLAUDE_PROXY_URL_KEYS = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
]);

const CLAUDE_PROXY_KEYS = new Set([
  ...CLAUDE_PROXY_URL_KEYS,
  'NO_PROXY',
  'no_proxy',
]);

const CLAUDE_NON_PROXY_SAFE_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'DISABLE_TELEMETRY',
  'DISABLE_ERROR_REPORTING',
  'DO_NOT_TRACK',
] as const;

export const CLAUDE_SAFE_SETTINGS_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  ...CLAUDE_NON_PROXY_SAFE_ENV_KEYS,
] as const;

const CLAUDE_SAFE_KEY_SET = new Set<string>(CLAUDE_SAFE_SETTINGS_ENV_KEYS);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function validateClaudeSafeEnvValue(key: string, value: unknown): string | undefined {
  if (!CLAUDE_SAFE_KEY_SET.has(key) || typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ENV_VALUE_LENGTH || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return undefined;
  }
  if (CLAUDE_PROXY_URL_KEYS.has(key)) {
    try {
      const parsed = new URL(trimmed);
      if (
        !['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol) ||
        !parsed.hostname
      ) {
        return undefined;
      }
      return trimmed;
    } catch {
      return undefined;
    }
  }
  if (key === 'ANTHROPIC_BASE_URL') {
    try {
      const parsed = new URL(trimmed);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
        return undefined;
      }
      return trimmed;
    } catch {
      return undefined;
    }
  }
  return trimmed;
}

export function resolveClaudeConfigDir(options: {
  configDir?: string;
  nativeConfig?: NativeConfig;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  if (options.configDir?.trim()) return options.configDir.trim();
  if (options.nativeConfig?.kind === 'claude' && options.nativeConfig.config_dir?.trim()) {
    return options.nativeConfig.config_dir.trim();
  }
  if (options.env?.CLAUDE_CONFIG_DIR?.trim()) {
    return options.env.CLAUDE_CONFIG_DIR.trim();
  }
  return path.join(executionHome(options.env).directory, '.claude');
}

export function hasDisabledSettingSourcesArg(args?: readonly string[]): boolean {
  if (!args?.length) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--setting-sources') {
      const next = args[i + 1];
      if (next !== undefined && next.trim() === '') return true;
    } else if (arg?.startsWith('--setting-sources=')) {
      if (arg.slice('--setting-sources='.length).trim() === '') return true;
    }
  }
  return false;
}

async function readBoundedSettingsJson(filePath: string): Promise<Record<string, unknown> | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(filePath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SETTINGS_BYTES) return null;
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (offset === 0 || offset > MAX_SETTINGS_BYTES) return null;
    const parsed: unknown = JSON.parse(buffer.subarray(0, offset).toString('utf8'));
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Safely extracts ONLY whitelisted network/proxy/endpoint/TLS/telemetry environment
 * variables from Claude's `settings.json` and `settings.local.json`.
 * Never loads hooks, plugins, credentials, or arbitrary shell commands, and degrades
 * silently to `{}` when files are missing, unreadable, or malformed.
 */
export async function readClaudeSettingsSafeEnv(
  configDir: string,
  options: { includeBaseUrl?: boolean } = {},
): Promise<Record<string, string>> {
  const includeBaseUrl = options.includeBaseUrl !== false;
  const extracted: Record<string, string> = {};
  if (!configDir || !path.isAbsolute(configDir)) return extracted;

  // Apply settings.json first, then settings.local.json so local overrides user settings.
  for (const filename of ['settings.json', 'settings.local.json']) {
    const doc = await readBoundedSettingsJson(path.join(configDir, filename));
    const rawEnv = doc && isPlainRecord(doc.env) ? doc.env : null;
    if (!rawEnv) continue;
    for (const key of CLAUDE_SAFE_SETTINGS_ENV_KEYS) {
      if (key === 'ANTHROPIC_BASE_URL' && !includeBaseUrl) continue;
      if (!Object.hasOwn(rawEnv, key)) continue;
      const validated = validateClaudeSafeEnvValue(key, rawEnv[key]);
      if (validated !== undefined) {
        extracted[key] = validated;
      }
    }
  }
  return extracted;
}

function hasOwnDefinedEnv(env: NodeJS.ProcessEnv, key: string): boolean {
  return Object.hasOwn(env, key) && env[key] !== undefined;
}

/**
 * Injects whitelisted network/proxy/TLS/telemetry env vars from Claude's user settings
 * when `--setting-sources ""` (restricted/isolated mode) bypasses `~/.claude/settings.json`.
 * Never overwrites any key already explicitly defined in `baseEnv`.
 */
export async function mergeClaudeSettingsSafeEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: {
    configDir?: string;
    nativeConfig?: NativeConfig;
    includeBaseUrl?: boolean;
  } = {},
): Promise<NodeJS.ProcessEnv> {
  const configDir = resolveClaudeConfigDir({
    configDir: options.configDir,
    nativeConfig: options.nativeConfig,
    env: baseEnv,
  });
  const safeEnv = await readClaudeSettingsSafeEnv(configDir, {
    includeBaseUrl: options.includeBaseUrl,
  });
  const keys = Object.keys(safeEnv);
  if (!keys.length) return { ...baseEnv };

  const merged: NodeJS.ProcessEnv = { ...baseEnv };

  // Handle proxy key groups so an explicit caller HTTPS_PROXY isn't shadowed by settings.json https_proxy (or vice versa).
  for (const [upper, lower] of CLAUDE_PROXY_KEY_GROUPS) {
    if (hasOwnDefinedEnv(baseEnv, upper) || hasOwnDefinedEnv(baseEnv, lower)) {
      continue;
    }
    if (safeEnv[upper] !== undefined) merged[upper] = safeEnv[upper];
    if (safeEnv[lower] !== undefined) merged[lower] = safeEnv[lower];
  }

  for (const key of CLAUDE_NON_PROXY_SAFE_ENV_KEYS) {
    if (CLAUDE_PROXY_KEYS.has(key)) continue;
    if (hasOwnDefinedEnv(baseEnv, key)) continue;
    if (safeEnv[key] !== undefined) merged[key] = safeEnv[key];
  }

  return merged;
}
