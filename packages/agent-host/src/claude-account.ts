import { execFile } from 'node:child_process';
import os from 'node:os';
import { z } from 'zod';
import type { AgentProfile } from './profile.ts';
import { nativeAgentEnvironment } from './native-config.ts';
import { runtimeSettings } from './runtime-settings.ts';
import { resolveAgentExecutableUpdate } from './agent-executable-update.ts';
import { redactClaudeAuthStatus } from './native-diagnostics.ts';

const label = z.string().min(1).max(320).refine(value => !/[\x00-\x1f\x7f]/.test(value));
export const claudeAccountSchema = z.object({
  status: z.enum(['available', 'unauthenticated', 'unavailable', 'unsupported']),
  email: label.nullable(), subscription: label.nullable(), auth_method: label.nullable(),
  observed_at: z.string().datetime().nullable(), checked_at: z.string().datetime(),
  stale: z.boolean(), reason: z.string().max(100).optional(), source: z.literal('claude_auth_status'),
  /** Opaque display-cache login location; never a capability or credential. */
  scope_key: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export type ClaudeAccount = z.infer<typeof claudeAccountSchema>;
export function unavailableClaudeAccount(reason: string): ClaudeAccount {
  return {status:'unavailable', email:null, subscription:null, auth_method:null,
    observed_at:null, checked_at:new Date().toISOString(), stale:false, reason, source:'claude_auth_status'};
}

/** Public account fields only. Never serialize native output or credentials. */
export function projectClaudeAccount(value: unknown, exitCode: number, environment: NodeJS.ProcessEnv): ClaudeAccount {
  const auth = redactClaudeAuthStatus(value, environment);
  const row = value as Record<string, unknown> | null;
  if (!row || typeof row.loggedIn !== 'boolean' || row.loggedIn !== (exitCode === 0) ||
      ![0,1].includes(exitCode) || auth.state === 'unknown')
    return unavailableClaudeAccount(auth.reason ?? 'CLAUDE_AUTH_STATUS_UNRECOGNIZED');
  const result = unavailableClaudeAccount(''); delete result.reason;
  result.observed_at = result.checked_at;
  result.status = row.loggedIn ? 'available' : 'unauthenticated';
  result.auth_method = label.safeParse(row.authMethod).success ? row.authMethod as string : null;
  if (row.loggedIn && auth.state !== 'external_provider' && ['claude.ai','oauth_token'].includes(String(row.authMethod))) {
    result.email = label.safeParse(row.email).success ? row.email as string : null;
    result.subscription = label.safeParse(row.subscriptionType).success ? row.subscriptionType as string : null;
  }
  return result;
}

export async function readClaudeAccount(profile: AgentProfile, signal?:AbortSignal): Promise<ClaudeAccount> {
  if (profile.provider !== 'claude') return {...unavailableClaudeAccount('PROVIDER_UNSUPPORTED'), status:'unsupported'};
  try {
    const environment = { ...(await nativeAgentEnvironment('claude', runtimeSettings(profile))), DISABLE_AUTOUPDATER: '1' };
    const executable = await resolveAgentExecutableUpdate({provider:'claude', executable:profile.executable!, executable_args:profile.executable_args});
    return await new Promise(resolve => {
      execFile(executable.executable, [...profile.executable_args, 'auth', 'status'], {
        env:environment, cwd:os.tmpdir(), windowsHide:true, encoding:'utf8', timeout:10000, maxBuffer:65536,signal,
      }, (error, stdout) => {
        const code = error?.code ?? 0;
        if (code !== 0 && code !== 1) return resolve(unavailableClaudeAccount(error?.killed ? 'ACCOUNT_READ_TIMEOUT' : 'ACCOUNT_READ_FAILED'));
        try { resolve(projectClaudeAccount(JSON.parse(stdout), code, environment)); }
        catch { resolve(unavailableClaudeAccount('CLAUDE_AUTH_STATUS_UNRECOGNIZED')); }
      });
    });
  } catch { return unavailableClaudeAccount('ACCOUNT_ENVIRONMENT_UNAVAILABLE'); }
}
