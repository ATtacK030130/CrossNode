import { t as agentT, useLocale } from './lib-i18n.ts';
export type AgentCharacter = 'deepseek' | 'codex' | 'claude' | 'antigravity' | 'minimax' | 'grok';

/** The registered CLI type owns the character, independently of its ID, model or appearance. */
export function characterRefForProvider(provider?: string): AgentCharacter | undefined {
  switch (provider) {
    case 'dsh': return 'deepseek';
    case 'codex': return 'codex';
    case 'claude': return 'claude';
    case 'antigravity': return 'antigravity';
    case 'minimax': return 'minimax';
    case 'grok': return 'grok';
    default: return undefined;
  }
}

export function characterLabelForProvider(provider?: string): string {
  switch (characterRefForProvider(provider)) {
    case 'deepseek': return agentT("小肥鱼", "Little Whale");
    case 'codex': return agentT("龙娘", "Dragon Girl");
    case 'claude': return agentT("Claude 娘", "Claude Girl");
    case 'antigravity': return agentT("Antigravity 娘", "Antigravity Girl");
    case 'minimax': return agentT("MiniMax 娘", "MiniMax Girl");
    case 'grok': return agentT("Grok 娘", "Grok Girl");
    default: return agentT("默认小人", "Default character");
  }
}
