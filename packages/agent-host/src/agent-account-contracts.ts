import { z } from 'zod';
import { antigravityAccountSchema, unavailableAntigravityAccount } from './antigravity-account.ts';
import { claudeAccountSchema, unavailableClaudeAccount } from './claude-account.ts';
import { codexAccountSchema, unavailableCodexAccount } from './codex-account.ts';
import { minimaxAccountSchema, unavailableMinimaxAccount } from './minimax-account.ts';

export const agentAccountSchema = z.discriminatedUnion('source', [
  claudeAccountSchema,
  codexAccountSchema,
  antigravityAccountSchema,
  minimaxAccountSchema,
]);
export type AgentAccount = z.infer<typeof agentAccountSchema>;
export type AccountProvider = 'claude' | 'codex' | 'antigravity' | 'minimax';
export function unavailableAgentAccount(provider: AccountProvider, reason: string): AgentAccount {
  if (provider === 'codex') return unavailableCodexAccount(reason);
  if (provider === 'antigravity') return unavailableAntigravityAccount(reason);
  if (provider === 'minimax') return unavailableMinimaxAccount(reason);
  return unavailableClaudeAccount(reason);
}
