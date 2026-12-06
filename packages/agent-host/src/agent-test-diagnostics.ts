import { z } from 'zod';

/** Bounded evidence about the reply; never contains prompt or response text. */
export const agentTestResponseDiagnosticsSchema = z.object({
  source: z.enum(['result', 'assistant', 'none']),
  characters: z.number().int().min(0).max(65536),
  empty: z.boolean(),
  nonce_present: z.boolean(),
  exact_match: z.boolean(),
  match_format: z.enum(['exact', 'labeled', 'quoted', 'code_fence', 'unmatched', 'empty']),
  normal_finish: z.boolean(),
  sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/).nullable(),
}).strict();
export type AgentTestResponseDiagnostics = z.infer<typeof agentTestResponseDiagnosticsSchema>;

/** Accept deterministic display wrappers, never search arbitrary prose for a token. */
export function canonicalAgentTestResponse(text: string, nonce: string) {
  let value = text.trim();
  let format: AgentTestResponseDiagnostics['match_format'] = value ? 'exact' : 'empty';
  for (let depth = 0; depth < 3 && value !== nonce; depth++) {
    const fence = /^```(?:text|plaintext)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(value);
    if (fence) {
      value = fence[1].trim();
      if (format === 'exact') format = 'code_fence';
    } else if (value.startsWith('CROSSNODE_CONNECTION_TEST_NONCE=')) {
      value = value.slice('CROSSNODE_CONNECTION_TEST_NONCE='.length).trim();
      if (format === 'exact') format = 'labeled';
    } else if (value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
       (value.startsWith("'") && value.endsWith("'")) ||
       (value.startsWith('`') && value.endsWith('`') && !value.startsWith('```')))) {
      value = value.slice(1, -1).trim();
      if (format === 'exact') format = 'quoted';
    } else break;
  }
  const matched = value === nonce;
  return { matched, value: matched ? nonce : null, format: matched ? format : text.trim() ? 'unmatched' as const : 'empty' as const };
}
