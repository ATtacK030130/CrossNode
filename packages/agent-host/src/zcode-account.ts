import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { agentEnvironment } from './runtime-settings.ts';
import {
  readZcodeCredentials,
  readZcodeProviderConfig,
  resolveZcodeLaunchExecutable,
  zcodeDataBaseDir,
} from './zcode-credentials.ts';

const cleanText = (value: unknown, max: number): string | null =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= max &&
  !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim()
    : null;

const label = z
  .string()
  .min(1)
  .max(320)
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value));

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BLOCKED_EXECUTABLE_ARG_PATTERN =
  /^--(?:dangerously-skip-permissions|permission-mode|yolo|allow-dangerously-skip-permissions)(?:=|$)/i;

export const zcodeAccountSchema = z
  .object({
    source: z.literal('zcode_cli'),
    status: z.enum(['available', 'unauthenticated', 'unavailable', 'unsupported']),
    email: label.nullable().default(null),
    subscription: label.nullable().default(null),
    auth_method: label.nullable().default(null),
    observed_at: z.string().datetime().nullable().default(null),
    checked_at: z.string().datetime(),
    stale: z.boolean().default(false),
    signed_in: z.boolean().nullable().default(null),
    plan: z.string().max(320).nullable().default(null),
    region: z.string().max(100).nullable().default(null),
    profile: z.string().max(100).nullable().default(null),
    account_label: label.nullable().default(null),
    active_provider: z.enum(['zai', 'bigmodel']).nullable().default(null),
    default_model: z.string().max(200).nullable().default(null),
    reason: z.string().max(100).nullable().default(null),
    message: z.string().max(400).nullable().default(null),
    /** Opaque display-cache login location; never a capability or credential. */
    scope_key: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();

export type ZcodeAccount = z.infer<typeof zcodeAccountSchema>;

export function zcodeDataDirectory(
  nativeConfig?: { kind: string; data_dir?: string; profile?: string } | null,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const dataDir = nativeConfig?.kind === 'zcode' ? nativeConfig.data_dir : undefined;
  return zcodeDataBaseDir(env, dataDir);
}

export function unavailableZcodeAccount(
  reason: string,
  message: string | null = null,
  scopeKey?: string,
): ZcodeAccount {
  return {
    source: 'zcode_cli',
    status: 'unavailable',
    email: null,
    subscription: null,
    auth_method: null,
    observed_at: null,
    checked_at: new Date().toISOString(),
    stale: false,
    signed_in: null,
    plan: null,
    region: null,
    profile: null,
    account_label: null,
    active_provider: null,
    default_model: null,
    reason: reason.slice(0, 100),
    message: cleanText(message, 400),
    ...(scopeKey ? { scope_key: scopeKey } : {}),
  };
}

export function unauthenticatedZcodeAccount(
  reason = 'AUTHENTICATION_REQUIRED',
  message: string | null = null,
  fields?: {
    profile?: string | null;
    default_model?: string | null;
    scope_key?: string;
  },
): ZcodeAccount {
  const now = new Date().toISOString();
  return {
    source: 'zcode_cli',
    status: 'unauthenticated',
    email: null,
    subscription: null,
    auth_method: null,
    observed_at: now,
    checked_at: now,
    stale: false,
    signed_in: false,
    plan: null,
    region: null,
    profile: cleanText(fields?.profile, 100),
    account_label: null,
    active_provider: null,
    default_model: cleanText(fields?.default_model, 200),
    reason: reason.slice(0, 100),
    message: cleanText(message, 400),
    ...(fields?.scope_key ? { scope_key: fields.scope_key } : {}),
  };
}

export function availableZcodeAccount(fields?: {
  email?: string | null;
  account_label?: string | null;
  active_provider?: 'zai' | 'bigmodel' | null;
  default_model?: string | null;
  plan?: string | null;
  region?: string | null;
  profile?: string | null;
  auth_method?: string | null;
  scope_key?: string;
}): ZcodeAccount {
  const now = new Date().toISOString();
  const plan = cleanText(fields?.plan, 320);
  const region = cleanText(fields?.region, 100);
  const profile = cleanText(fields?.profile, 100);
  const authMethod = cleanText(fields?.auth_method, 320);
  const email = cleanText(fields?.email, 320);
  const accountLabel = cleanText(fields?.account_label, 320);
  const defaultModel = cleanText(fields?.default_model, 200);
  return {
    source: 'zcode_cli',
    status: 'available',
    email,
    subscription: plan,
    auth_method: authMethod,
    observed_at: now,
    checked_at: now,
    stale: false,
    signed_in: true,
    plan,
    region,
    profile,
    account_label: accountLabel,
    active_provider: fields?.active_provider ?? null,
    default_model: defaultModel,
    reason: null,
    message: null,
    ...(fields?.scope_key ? { scope_key: fields.scope_key } : {}),
  };
}

export interface ReadZcodeAccountOptions {
  executable?: string;
  executableArgs?: string[];
  executable_args?: string[];
  environment_keys?: string[];
  env?: NodeJS.ProcessEnv;
  nativeConfig?: { kind: string; data_dir?: string; profile?: string } | null;
  native_config?: { kind: string; data_dir?: string; profile?: string } | null;
  signal?: AbortSignal;
}

async function checkExecutableAvailable(
  executable: string,
  executableArgs: string[],
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    const launch = await resolveZcodeLaunchExecutable(executable, executableArgs, env);
    if (launch.scriptPath) {
      await fs.access(launch.scriptPath);
      return true;
    }
    if (path.isAbsolute(launch.executable)) {
      await fs.access(launch.executable);
      return true;
    }
    const pathEntries = (env.PATH ?? env.Path ?? '')
      .split(path.delimiter)
      .map((entry) => entry.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    const exts =
      process.platform === 'win32'
        ? ['', '.exe', '.cmd', '.bat', '.cjs']
        : [''];
    for (const dir of pathEntries) {
      for (const ext of exts) {
        try {
          const full = path.join(dir, `${launch.executable}${ext}`);
          if ((await fs.stat(full)).isFile()) return true;
        } catch {
          /* Keep scanning PATH. */
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Inspect local ZCode account status passively without calling any LLM.
 * Never exposes raw API keys, OAuth tokens, or JWT tokens.
 */
export async function readZcodeAccount(
  options: ReadZcodeAccountOptions = {},
  signal?: AbortSignal,
): Promise<ZcodeAccount> {
  const effectiveSignal = signal ?? options.signal;
  if (effectiveSignal?.aborted) {
    return unavailableZcodeAccount('CANCELLED');
  }

  const rawNativeConfig = options.nativeConfig ?? options.native_config ?? null;
  const nativeConfig = rawNativeConfig?.kind === 'zcode' ? rawNativeConfig : null;
  const profileName = nativeConfig?.profile?.trim() || null;
  if (profileName && !PROFILE_NAME_PATTERN.test(profileName)) {
    return unavailableZcodeAccount('NATIVE_CONFIG_INVALID', 'Invalid ZCode profile name.');
  }

  const executableArgs = options.executableArgs ?? options.executable_args ?? [];
  if (executableArgs.some((arg) => BLOCKED_EXECUTABLE_ARG_PATTERN.test(arg))) {
    return unavailableZcodeAccount('NATIVE_CONFIG_INVALID');
  }

  const baseEnv: NodeJS.ProcessEnv = options.env
    ? { ...options.env }
    : options.environment_keys?.length
      ? agentEnvironment(options.environment_keys)
      : agentEnvironment([]);

  const dataDir = zcodeDataDirectory(nativeConfig, baseEnv);
  const scopeKey = createHash('sha256')
    .update(JSON.stringify([dataDir, profileName ?? '']))
    .digest('hex');

  // Verify binary availability when an executable is provided.
  const executable = options.executable?.trim();
  if (executable) {
    const available = await checkExecutableAvailable(executable, executableArgs, baseEnv);
    if (!available) {
      return unavailableZcodeAccount(
        'EXECUTABLE_UNAVAILABLE',
        'ZCode CLI executable was not found or is not accessible.',
        scopeKey,
      );
    }
  }

  effectiveSignal?.throwIfAborted();

  const [creds, providerConfig] = await Promise.all([
    readZcodeCredentials(baseEnv, nativeConfig?.data_dir),
    readZcodeProviderConfig(baseEnv, nativeConfig?.data_dir),
  ]);

  const defaultModel = providerConfig.defaultModelSelection
    ? `${providerConfig.defaultModelSelection.providerId}/${providerConfig.defaultModelSelection.modelId}`
    : null;

  const codingPlanProviderIds = Object.keys(creds.codingPlanKeys);
  const oauthProviders = Object.keys(creds.oauthAccessTokens);
  const hasLocalAccountAuth =
    codingPlanProviderIds.length > 0 ||
    oauthProviders.length > 0 ||
    Boolean(creds.jwtToken);

  const activeProvider: 'zai' | 'bigmodel' | null =
    creds.activeProvider ??
    (codingPlanProviderIds.some((id) => id.includes('bigmodel')) ||
    Boolean(creds.oauthAccessTokens.bigmodel)
      ? 'bigmodel'
      : codingPlanProviderIds.some((id) => id.includes('zai')) ||
          Boolean(creds.oauthAccessTokens.zai)
        ? 'zai'
        : null);

  if (hasLocalAccountAuth) {
    const email = creds.userInfo?.email ?? null;
    const accountLabel =
      creds.userInfo?.name ?? creds.userInfo?.email ?? creds.userInfo?.userId ?? null;
    const plan =
      activeProvider === 'bigmodel'
        ? 'BigModel Coding Plan'
        : activeProvider === 'zai'
          ? 'Z.AI Coding Plan'
          : 'ZCode';
    const region = activeProvider === 'bigmodel' ? 'cn' : activeProvider === 'zai' ? 'global' : null;
    const authMethod =
      oauthProviders.length > 0
        ? 'oauth'
        : codingPlanProviderIds.length > 0
          ? 'coding_plan_api_key'
          : 'jwt';

    return availableZcodeAccount({
      email,
      account_label: accountLabel,
      active_provider: activeProvider,
      default_model: defaultModel,
      plan,
      region,
      profile: profileName,
      auth_method: authMethod,
      scope_key: scopeKey,
    });
  }

  // Check personal BYOK providers or env API keys.
  const hasPersonalProviderKeys = Object.keys(creds.providerApiKeys).length > 0;
  const hasEnvApiKey = Boolean(
    baseEnv.ZCODE_API_KEY?.trim() ||
      baseEnv.ZAI_API_KEY?.trim() ||
      baseEnv.BIGMODEL_API_KEY?.trim() ||
      baseEnv.ZHIPU_API_KEY?.trim(),
  );
  if (hasPersonalProviderKeys || hasEnvApiKey) {
    const envRegion = baseEnv.BIGMODEL_API_KEY?.trim() || baseEnv.ZHIPU_API_KEY?.trim()
      ? 'cn'
      : baseEnv.ZAI_API_KEY?.trim()
        ? 'global'
        : null;
    return availableZcodeAccount({
      email: null,
      account_label: hasPersonalProviderKeys ? 'Personal Provider' : 'API Key',
      active_provider: envRegion === 'cn' ? 'bigmodel' : envRegion === 'global' ? 'zai' : null,
      default_model: defaultModel,
      plan: 'API Key',
      region: envRegion,
      profile: profileName,
      auth_method: 'api_key',
      scope_key: scopeKey,
    });
  }

  if (creds.hasEncryptedCredentials && creds.decryptError) {
    return unavailableZcodeAccount(
      'CREDENTIAL_DECRYPT_FAILED',
      creds.decryptError,
      scopeKey,
    );
  }

  return unauthenticatedZcodeAccount(
    'AUTHENTICATION_REQUIRED',
    'No ZCode credentials found. Run `zcode login` or configure an API key.',
    {
      profile: profileName,
      default_model: defaultModel,
      scope_key: scopeKey,
    },
  );
}
