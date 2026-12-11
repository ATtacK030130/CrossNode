import { execFile } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  hasExplicitProxy,
  parseWindowsProxyServer,
  readWindowsSystemProxy,
} from './antigravity-proxy.ts';
import { classifyGrokText } from './grok-diagnostics.ts';
import { probeGrokAcp } from './grok-acp-probe.ts';
import { terminateOwned } from './owned-process.ts';
import { agentEnvironment } from './runtime-settings.ts';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): value is ObjectValue =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const cleanText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim()
    : null;

const label = z
  .string()
  .min(1)
  .max(320)
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value));

const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';
const PROXY_CACHE_MS = 10_000;
let cachedGrokProxy: { at: number; value: Promise<Record<string, string>> } | undefined;

export const grokAccountSchema = z
  .object({
    source: z.literal('grok_acp'),
    status: z.enum(['available', 'unauthenticated', 'unavailable', 'unsupported']),
    email: label.nullable().default(null),
    subscription: label.nullable().default(null),
    auth_method: label.nullable().default(null),
    observed_at: z.string().datetime().nullable().default(null),
    checked_at: z.string().datetime(),
    stale: z.boolean().default(false),
    signed_in: z.boolean().nullable().default(null),
    plan: z.string().max(320).nullable().default(null),
    user_name: z.string().max(120).nullable().default(null),
    reason: z.string().max(100).nullable().default(null),
    message: z.string().max(400).nullable().default(null),
    /** Opaque display-cache login location; never a capability or credential. */
    scope_key: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();

export type GrokAccount = z.infer<typeof grokAccountSchema>;

export interface GrokNativeConfig {
  kind: 'grok';
  grok_home?: string;
}

export function unavailableGrokAccount(
  reason: string,
  message: string | null = null,
): GrokAccount {
  return {
    source: 'grok_acp',
    status: 'unavailable',
    email: null,
    subscription: null,
    auth_method: null,
    observed_at: null,
    checked_at: new Date().toISOString(),
    stale: false,
    signed_in: null,
    plan: null,
    user_name: null,
    reason: reason.slice(0, 100),
    message: cleanText(message, 400),
  };
}

export function unauthenticatedGrokAccount(
  reason = 'AUTHENTICATION_REQUIRED',
  message: string | null = null,
): GrokAccount {
  const now = new Date().toISOString();
  return {
    source: 'grok_acp',
    status: 'unauthenticated',
    email: null,
    subscription: null,
    auth_method: null,
    observed_at: now,
    checked_at: now,
    stale: false,
    signed_in: false,
    plan: null,
    user_name: null,
    reason: reason.slice(0, 100),
    message: cleanText(message, 400),
  };
}

export function availableGrokAccount(fields?: {
  email?: string | null;
  plan?: string | null;
  user_name?: string | null;
  auth_method?: string | null;
}): GrokAccount {
  const now = new Date().toISOString();
  const email = cleanText(fields?.email, 320);
  const plan = cleanText(fields?.plan, 320);
  const userName = cleanText(fields?.user_name, 120);
  const authMethod = cleanText(fields?.auth_method, 320);
  return {
    source: 'grok_acp',
    status: 'available',
    email,
    subscription: plan,
    auth_method: authMethod,
    observed_at: now,
    checked_at: now,
    stale: false,
    signed_in: true,
    plan,
    user_name: userName,
    reason: null,
    message: null,
  };
}

export function grokHomeDirectory(
  nativeConfig?: GrokNativeConfig | null,
  env: NodeJS.ProcessEnv = process.env,
  executable?: string,
): string {
  const explicit = nativeConfig?.grok_home?.trim();
  if (explicit) return path.resolve(explicit);
  const envHome = env.GROK_HOME?.trim();
  if (envHome) return path.resolve(envHome);
  const ambientHome = env !== process.env ? process.env.GROK_HOME?.trim() : undefined;
  if (ambientHome) return path.resolve(ambientHome);
  const home =
    process.platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir()
      : env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir();
  const defaultHome = path.join(home, '.grok');
  const trimmedExec = executable?.trim();
  if (trimmedExec && path.isAbsolute(trimmedExec)) {
    const binDir = path.dirname(trimmedExec);
    if (path.basename(binDir).toLowerCase() === 'bin') {
      const candidate = path.dirname(binDir);
      if (path.resolve(candidate) !== path.resolve(defaultHome)) {
        try {
          const defaultHasAuth = fsSync.existsSync(path.join(defaultHome, 'auth.json'));
          if (!defaultHasAuth && fsSync.statSync(path.join(candidate, 'auth.json')).isFile()) {
            return candidate;
          }
        } catch {
          // ignore filesystem stat failure
        }
      }
    }
  }
  return defaultHome;
}

/**
 * Grok Build CLI and its bundled Node.js agent-host honor HTTP_PROXY / HTTPS_PROXY,
 * but on Windows do not reliably inherit WinINET system proxy settings.
 * Always use http:// for loopback system proxies because bundled Node/undici rejects socks5://.
 */
export async function resolveGrokProxyEnv(
  env: NodeJS.ProcessEnv,
): Promise<Record<string, string>> {
  if (hasExplicitProxy(env)) return {};
  if (process.platform !== 'win32') return {};
  const now = Date.now();
  if (!cachedGrokProxy || now - cachedGrokProxy.at > PROXY_CACHE_MS) {
    cachedGrokProxy = {
      at: now,
      value: readWindowsSystemProxy()
        .then((setting) => {
          const endpoint = setting.enabled ? parseWindowsProxyServer(setting.server) : null;
          if (!endpoint) return {};
          const proxyUrl = `http://${endpoint.host}:${endpoint.port}`;
          const out: Record<string, string> = {
            HTTP_PROXY: proxyUrl,
            HTTPS_PROXY: proxyUrl,
          };
          if (!env.NO_PROXY && !env.no_proxy) out.NO_PROXY = DEFAULT_NO_PROXY;
          return out;
        })
        .catch(() => ({})),
    };
  }
  return cachedGrokProxy.value;
}

export async function prepareGrokChildEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  nativeConfig?: GrokNativeConfig | null,
  options?: { isolateExternalIntegrations?: boolean; executable?: string },
): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  env.GROK_HOME = grokHomeDirectory(nativeConfig, env, options?.executable);
  const proxyEnv = await resolveGrokProxyEnv(env);
  for (const [key, value] of Object.entries(proxyEnv)) {
    if (value && !env[key]) env[key] = value;
  }
  if (options?.isolateExternalIntegrations !== false) {
    env.GROK_CLAUDE_MCPS_ENABLED = 'false';
    env.GROK_CURSOR_MCPS_ENABLED = 'false';
    env.GROK_CLAUDE_HOOKS_ENABLED = 'false';
    env.GROK_CLAUDE_SKILLS_ENABLED = 'false';
  }
  return env;
}

function runGrokJsonCommand(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string; exitCode: number | null; error?: Error }> {
  return new Promise((resolve) => {
    let onAbort: (() => void) | undefined;
    const child = execFile(
      executable,
      args,
      {
        env,
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        const exitCode =
          error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
            ? ((error as unknown as { code: number }).code)
            : error
              ? 1
              : 0;
        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          exitCode,
          ...(error ? { error } : {}),
        });
      },
    );
    if (signal) {
      onAbort = () => {
        if (child.stdin && child.stdout && child.stderr) {
          void terminateOwned(child as Parameters<typeof terminateOwned>[0], { gracefulMs: 500 }).catch(() => {});
        } else {
          try { child.kill(); } catch { /* ignore */ }
        }
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function parseJsonObject(raw: string): ObjectValue | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return record(parsed) ? parsed : null;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(trimmed.slice(start, end + 1));
        return record(parsed) ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export interface GrokAccountOptions {
  provider?: string;
  executable?: string;
  executable_args?: string[];
  environment_keys?: string[];
  nativeConfig?: GrokNativeConfig | null;
  native_config?: Record<string, unknown> | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function resolveGrokNativeConfig(options: GrokAccountOptions): GrokNativeConfig | undefined {
  if (options.nativeConfig?.kind === 'grok') return options.nativeConfig;
  if (options.native_config?.kind === 'grok') {
    const home =
      typeof options.native_config.grok_home === 'string' &&
      options.native_config.grok_home.trim()
        ? options.native_config.grok_home.trim()
        : undefined;
    return { kind: 'grok', ...(home ? { grok_home: home } : {}) };
  }
  return undefined;
}

export async function readGrokAccount(options: GrokAccountOptions): Promise<GrokAccount> {
  if (options.provider && options.provider !== 'grok') {
    return unavailableGrokAccount('PROVIDER_MISMATCH');
  }
  const executable = options.executable?.trim() || 'grok';
  const nativeConfig = resolveGrokNativeConfig(options);
  const baseEnv = agentEnvironment(options.environment_keys ?? []);
  const env = await prepareGrokChildEnvironment(baseEnv, nativeConfig, {
    isolateExternalIntegrations: false,
    executable,
  });
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 15_000, 3_000), 30_000);

  if (options.signal?.aborted) return unavailableGrokAccount('CANCELLED');

  const prefixArgs = options.executable_args ?? [];
  const [whoamiRes, aboutRes] = await Promise.all([
    runGrokJsonCommand(executable, [...prefixArgs, 'whoami', '--format', 'json'], env, timeoutMs, options.signal),
    runGrokJsonCommand(executable, [...prefixArgs, 'about', '--json'], env, timeoutMs, options.signal),
  ]);

  if (options.signal?.aborted) return unavailableGrokAccount('CANCELLED');

  const whoami = parseJsonObject(whoamiRes.stdout);
  const about = parseJsonObject(aboutRes.stdout);
  const hasApiKey = Boolean(env.XAI_API_KEY?.trim());

  if (whoami && whoami.isAuthenticated === true) {
    const userInfo = record(whoami.userInfo) ? whoami.userInfo : undefined;
    const email =
      cleanText(userInfo?.email, 320) ?? cleanText(about?.userEmail, 320);
    const userName = cleanText(userInfo?.firstName, 120);
    const tier = cleanText(about?.subscriptionTier, 120);
    return availableGrokAccount({
      email,
      plan: tier ?? (hasApiKey ? 'API Key' : null),
      user_name: userName,
      auth_method: hasApiKey ? 'api_key' : 'oauth',
    });
  }

  // Only treat XAI_API_KEY as available when CLI `about --json` exited cleanly and confirmed an account/tier.
  if (hasApiKey && about && aboutRes.exitCode === 0 && (cleanText(about.subscriptionTier, 120) || cleanText(about.userEmail, 320))) {
    return availableGrokAccount({
      email: cleanText(about.userEmail, 320),
      plan: cleanText(about.subscriptionTier, 120) ?? 'API Key',
      auth_method: 'api_key',
    });
  }

  // If auth.json exists locally on disk, report auth/network carefully instead of false unauthenticated
  const combinedErr = `${whoamiRes.stderr}\n${aboutRes.stderr}\n${whoamiRes.error?.message ?? ''}`;
  const classified = classifyGrokText(combinedErr);
  if (classified === 'NETWORK_UNREACHABLE') {
    return unavailableGrokAccount('NETWORK_UNREACHABLE', 'Cannot reach Grok authentication service.');
  }
  if (whoami && whoami.isAuthenticated === false) {
    return unauthenticatedGrokAccount(
      'AUTHENTICATION_REQUIRED',
      cleanText(whoami.message, 400) ?? 'Sign in with `grok login`.',
    );
  }
  // Check whether binary is missing before attempting an ACP fallback.
  const enoent =
    whoamiRes.error &&
    'code' in whoamiRes.error &&
    (whoamiRes.error as NodeJS.ErrnoException).code === 'ENOENT';
  if (enoent) {
    return unavailableGrokAccount('EXECUTABLE_NOT_FOUND', `Grok CLI not found: ${executable}`);
  }

  // Fallback for Grok `[stable]` releases (e.g. 1.0.106) that lack `whoami` and omit account fields
  // from `about --json`: authenticate over ACP stdio and optionally query `_x.ai/account/usage` for plan.
  const acpProbe = await probeGrokAcp({
    executable,
    executableArgs: prefixArgs,
    env,
    timeoutMs: Math.max(timeoutMs, 20_000),
    signal: options.signal,
    readUsage: true,
  });
  if (options.signal?.aborted) return unavailableGrokAccount('CANCELLED');
  if (acpProbe.enoent) {
    return unavailableGrokAccount('EXECUTABLE_NOT_FOUND', `Grok CLI not found: ${executable}`);
  }
  if (acpProbe.signedIn) {
    const email =
      cleanText(acpProbe.authMeta?.email, 320) ?? cleanText(about?.userEmail, 320);
    const tier =
      cleanText(acpProbe.authMeta?.subscription_tier, 120) ??
      cleanText(acpProbe.usage?.plan, 120) ??
      cleanText(acpProbe.usage?.planName, 120) ??
      cleanText(acpProbe.usage?.tier, 120) ??
      cleanText(about?.subscriptionTier, 120);
    const authMode = cleanText(acpProbe.authMeta?.auth_mode, 120)?.toLowerCase();
    const authMethod =
      hasApiKey || authMode === 'apikey' || authMode === 'api_key' ? 'api_key' : 'oauth';
    return availableGrokAccount({
      email,
      plan: tier ?? (hasApiKey ? 'API Key' : null),
      auth_method: authMethod,
    });
  }
  if (acpProbe.authError === 'AUTHENTICATION_REQUIRED') {
    return unauthenticatedGrokAccount('AUTHENTICATION_REQUIRED', 'Sign in with `grok login`.');
  }
  if (acpProbe.authError === 'NETWORK_UNREACHABLE') {
    return unavailableGrokAccount('NETWORK_UNREACHABLE', 'Cannot reach Grok authentication service.');
  }

  try {
    const authPath = path.join(grokHomeDirectory(nativeConfig, env, executable), 'auth.json');
    const stat = await fs.stat(authPath);
    if (stat.isFile() && stat.size > 0) {
      return unavailableGrokAccount(
        'ACCOUNT_READ_FAILED',
        cleanText(`${combinedErr}\n${acpProbe.stderrText}`, 400),
      );
    }
  } catch {
    // no auth.json -> unauthenticated
  }
  return unauthenticatedGrokAccount('AUTHENTICATION_REQUIRED', 'Sign in with `grok login`.');
}
