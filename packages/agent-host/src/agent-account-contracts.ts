import { z } from 'zod';
import { antigravityAccountSchema, unavailableAntigravityAccount } from './antigravity-account.ts';
import { claudeAccountSchema, unavailableClaudeAccount } from './claude-account.ts';
import { codexAccountSchema, unavailableCodexAccount } from './codex-account.ts';

export const agentAccountSchema = z.discriminatedUnion('source', [
  claudeAccountSchema,
  codexAccountSchema,
  antigravityAccountSchema,
]);
export type AgentAccount = z.infer<typeof agentAccountSchema>;
export type AccountProvider = 'claude' | 'codex' | 'antigravity';
export function unavailableAgentAccount(provider: AccountProvider, reason: string): AgentAccount {
  if (provider === 'codex') return unavailableCodexAccount(reason);
  if (provider === 'antigravity') return unavailableAntigravityAccount(reason);
  return unavailableClaudeAccount(reason);
}
