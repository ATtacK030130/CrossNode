import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { NativeConfig } from './profile.ts';

/**
 * Strictly allowlisted non-sensitive network, proxy, CA bundle, and telemetry
 * flags that may be bridged from Claude's user `settings.json` `env` block
 * ONLY when Claude is launched with user setting sources disabled
 * (e.g. `--setting-sources ""` in read-only / restricted sessions).
 *
 * Shared with probes: NEVER add auth tokens, API keys, custom endpoints
 * (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_BASE_URL,
 * CLAUDE_CODE_OAUTH_TOKEN), execution/injection variables (NODE_OPTIONS, PATH,
 * LD_PRELOAD, DYLD_*), hooks, or plugins.
 */
export const CLAUDE_SETTINGS_SAFE_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'NODE_USE_SYSTEM_CA',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'DISABLE_TELEMETRY',
  'DISABLE_ERROR_REPORTING',
] as const;

export type ClaudeSettingsSafeEnvKey = (typeof CLAUDE_SETTINGS_SAFE_ENV_KEYS)[number];

const MAX_SETTINGS_BYTES = 512 * 1024;
const MAX_ENV_VALUE_LENGTH = 4096;

const CLAUDE_PROXY_URL_KEYS = new Set<string>([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
]);

const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);

function safeHomedir(): string | undefined {
  try {
    const dir = os.homedir();
    return typeof dir === 'string' && dir.trim().length > 0 ? dir.trim() : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeSafeEnvValue(key: ClaudeSettingsSafeEnvKey, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.length > MAX_ENV_VALUE_LENGTH || /[\x00-\x1f\x7f]/.test(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (CLAUDE_PROXY_URL_KEYS.has(key)) {
    if (/\s/.test(trimmed)) return undefined;
    try {
      const parsed = new URL(trimmed);
      if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) return undefined;
    } catch {
      return undefined;
    }
  }
  return trimmed;
}

/**
 * Returns true when CLI arguments explicitly pass `--setting-sources` without
 * `'user'`, meaning Claude Code will not read `~/.claude/settings.json`
 * (or `$CLAUDE_CONFIG_DIR/settings.json`) on its own.
 */
export function claudeArgsDisableUserSettings(args: readonly string[]): boolean {
  let hasFlag = false;
  let includesUser = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let raw: string | undefined;
    if (arg === '--setting-sources') {
      if (i + 1 < args.length) raw = args[++i];
    } else if (arg.startsWith('--setting-sources=')) {
      raw = arg.slice('--setting-sources='.length);
    }
    if (raw !== undefined) {
      hasFlag = true;
      const values = raw
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      includesUser = values.includes('user');
    }
  }
  return hasFlag && !includesUser;
}

function lookupEnvValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (typeof direct === 'string' && direct.trim().length > 0) return direct.trim();
  if (process.platform !== 'win32') return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === target && typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

/** Resolve Claude's user `settings.json` path from `nativeConfig.config_dir`, `CLAUDE_CONFIG_DIR`, or home. */
export function resolveClaudeSettingsPath(
  env: NodeJS.ProcessEnv = process.env,
  options?: { nativeConfig?: NativeConfig },
): string | undefined {
  if (options?.nativeConfig?.kind === 'claude') {
    const configDir = options.nativeConfig.config_dir?.trim();
    if (configDir) return path.join(configDir, 'settings.json');
  }
  const explicitDir = lookupEnvValue(env, 'CLAUDE_CONFIG_DIR');
  if (explicitDir) return path.join(explicitDir, 'settings.json');
  const home =
    process.platform === 'win32'
      ? lookupEnvValue(env, 'USERPROFILE') || lookupEnvValue(env, 'HOME') || safeHomedir()
      : lookupEnvValue(env, 'HOME') || lookupEnvValue(env, 'USERPROFILE') || safeHomedir();
  if (!home) return undefined;
  return path.join(home, '.claude', 'settings.json');
}

/**
 * Extract only strictly allowlisted proxy/CA/telemetry keys from a parsed
 * Claude `settings.json` value. Never throws.
 */
export function extractSafeClaudeSettingsEnv(parsed: unknown): Record<string, string> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const rawEnv = (parsed as Record<string, unknown>).env;
  if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) return {};
  const extracted: Record<string, string> = {};
  for (const key of CLAUDE_SETTINGS_SAFE_ENV_KEYS) {
    if (!Object.hasOwn(rawEnv, key)) continue;
    const sanitized = sanitizeSafeEnvValue(key, (rawEnv as Record<string, unknown>)[key]);
    if (sanitized !== undefined) extracted[key] = sanitized;
  }
  return extracted;
}

/**
 * Read one snapshot so the endpoint and its credential always come from the same file.
 */
async function readClaudeSettings(
  env: NodeJS.ProcessEnv,
  options?: { nativeConfig?: NativeConfig },
): Promise<unknown> {
  try {
    const file = resolveClaudeSettingsPath(env, options);
    if (!file) return {};
    const handle = await fs.open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SETTINGS_BYTES) return {};
      const bytes = Buffer.alloc(MAX_SETTINGS_BYTES + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead <= 0 || bytesRead > MAX_SETTINGS_BYTES) return {};
      let text = bytes.subarray(0, bytesRead).toString('utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return JSON.parse(text);
    } finally {
      await handle.close();
    }
  } catch {
    return {};
  }
}

export async function readClaudeSettingsSafeEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: { nativeConfig?: NativeConfig },
): Promise<Record<string, string>> {
  return extractSafeClaudeSettingsEnv(await readClaudeSettings(env, options));
}

/**
 * Merge strictly allowlisted env vars into `targetEnv` without ever overwriting
 * an env var that is already explicitly set (non-empty) in `targetEnv`
 * (including case-insensitive variants such as `HTTPS_PROXY` vs `https_proxy`).
 */
export function mergeClaudeSettingsSafeEnv(
  targetEnv: NodeJS.ProcessEnv,
  safeEnv: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const explicitKeysLower = new Set<string>();
  for (const [key, value] of Object.entries(targetEnv)) {
    if (typeof value === 'string' && value.trim().length > 0) {
      explicitKeysLower.add(key.toLowerCase());
    }
  }
  const merged: NodeJS.ProcessEnv = { ...targetEnv };
  for (const key of CLAUDE_SETTINGS_SAFE_ENV_KEYS) {
    if (!Object.hasOwn(safeEnv, key)) continue;
    const sanitized = sanitizeSafeEnvValue(key, safeEnv[key]);
    if (sanitized === undefined) continue;
    if (explicitKeysLower.has(key.toLowerCase())) continue;
    for (const existingKey of Object.keys(merged)) {
      if (
        existingKey !== key &&
        existingKey.toLowerCase() === key.toLowerCase() &&
        (typeof merged[existingKey] !== 'string' || merged[existingKey].trim().length === 0)
      ) {
        delete merged[existingKey];
      }
    }
    merged[key] = sanitized;
  }
  return merged;
}

/** Read allowlisted env vars from Claude `settings.json` and merge into `targetEnv`. */
export async function mergeClaudeSettingsSafeEnvFromDisk(
  targetEnv: NodeJS.ProcessEnv,
  options?: { nativeConfig?: NativeConfig },
): Promise<NodeJS.ProcessEnv> {
  const safeEnv = await readClaudeSettingsSafeEnv(targetEnv, options);
  return mergeClaudeSettingsSafeEnv(targetEnv, safeEnv);
}

const routeCredentials = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const;
const routeModels = [
  'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
];

/** Only for a restricted Claude child with a profile-bound user directory, never a probe. */
export async function restrictedClaudeEnvironment(env: NodeJS.ProcessEnv, nativeConfig: NativeConfig) {
  const settings = await readClaudeSettings(env, { nativeConfig });
  const child = mergeClaudeSettingsSafeEnv(env, extractSafeClaudeSettingsEnv(settings));
  // An explicit route owns its entire auth/endpoint pair. Never attach a disk token
  // to a different endpoint, or redirect a profile credential to a disk endpoint.
  if ([...routeCredentials, 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
    .some(key => lookupEnvValue(env, key))) return child;

  const source = (settings as { env?: Record<string, unknown> } | null)?.env;
  if (!source) return child;
  const value = (key: string) => {
    const raw = source[key];
    return typeof raw === 'string' && !/[\0\r\n]/.test(raw) ? raw.trim() : '';
  };
  if (!routeCredentials.some(value)) return child;
  if (source.ANTHROPIC_BASE_URL !== undefined && !value('ANTHROPIC_BASE_URL')) return child;
  for (const key of [...routeCredentials, 'ANTHROPIC_BASE_URL', ...routeModels]) {
    const configured = value(key);
    if (configured && !lookupEnvValue(env, key)) child[key] = configured;
  }
  return child;
}
