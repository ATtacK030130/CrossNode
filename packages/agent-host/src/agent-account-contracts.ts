import { z } from 'zod';
import { antigravityAccountSchema, unavailableAntigravityAccount } from './antigravity-account.ts';
import { claudeAccountSchema, unavailableClaudeAccount } from './claude-account.ts';
import { codexAccountSchema, unavailableCodexAccount } from './codex-account.ts';
import { minimaxAccountSchema, unavailableMinimaxAccount } from './minimax-account.ts';
import { unavailableZcodeAccount, zcodeAccountSchema } from './zcode-account.ts';
import { grokAccountSchema, unavailableGrokAccount } from './grok-account.ts';

export const unsupportedAccountSchema = z
  .object({
    status: z.enum(['available', 'unauthenticated', 'unavailable', 'unsupported']),
    email: z.string().max(320).nullable(),
    subscription: z.string().max(320).nullable(),
    auth_method: z.string().max(320).nullable(),
    observed_at: z.string().datetime().nullable(),
    checked_at: z.string().datetime(),
    stale: z.boolean(),
    reason: z.string().max(100).optional(),
    source: z.literal('unsupported'),
    scope_key: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();

export function unsupportedAgentAccount(
  reason = 'PROVIDER_UNSUPPORTED',
): z.infer<typeof unsupportedAccountSchema> {
  return {
    status: 'unsupported',
    email: null,
    subscription: null,
    auth_method: null,
    observed_at: null,
    checked_at: new Date().toISOString(),
    stale: false,
    reason,
    source: 'unsupported',
  };
}

export const agentAccountSchema = z.discriminatedUnion('source', [
  claudeAccountSchema,
  codexAccountSchema,
  antigravityAccountSchema,
  minimaxAccountSchema,
  zcodeAccountSchema,
  grokAccountSchema,
  unsupportedAccountSchema,
]);
export type AgentAccount = z.infer<typeof agentAccountSchema>;
export type AccountProvider = 'claude' | 'codex' | 'antigravity' | 'minimax' | 'zcode' | 'grok';
export function unavailableAgentAccount(provider: AccountProvider, reason: string): AgentAccount {
  if (provider === 'codex') return unavailableCodexAccount(reason);
  if (provider === 'antigravity') return unavailableAntigravityAccount(reason);
  if (provider === 'minimax') return unavailableMinimaxAccount(reason);
  if (provider === 'zcode') return unavailableZcodeAccount(reason);
  if (provider === 'grok') return unavailableGrokAccount(reason);
  if (provider === 'claude') return unavailableClaudeAccount(reason);
  throw new Error(`Account probe is unsupported for provider: ${String(provider)}`);
}
