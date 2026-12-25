import type { Files } from '../../p0-host/src/files.ts';
import { estimateTokensForText } from './context-breakdown.ts';

export const PROJECT_RULES_MARKER = '[Crossnode project rules]';
/** What Codex reads from project docs by default. Longer files are cut, and the text says so. */
export const PROJECT_RULES_MAX_BYTES = 32 * 1024;

export interface ProjectRulesContext {
  text: string;
  files: Array<{ path: string; tokens: number }>;
}

/**
 * Whether the CLI finds the project's rule files by itself. It needs the project as its working
 * directory, and DeepSeek Harness also needs its agent-instructions plugin, which Crossnode's
 * generated profile does not mount.
 */
export function loadsProjectRulesItself(provider: string, cwdIsWorkspace: boolean): boolean {
  return cwdIsWorkspace && provider !== 'dsh';
}

/** The root AGENTS.md and CLAUDE.md for an Agent that cannot load them. A bad file never stops the turn. */
export async function projectRulesContext(files: Pick<Files, 'read'>): Promise<ProjectRulesContext> {
  const blocks: string[] = [];
  const attached: ProjectRulesContext['files'] = [];
  const seen = new Set<string>();
  let budget = PROJECT_RULES_MAX_BYTES;
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    let content: string;
    try {
      content = (await files.read(name)).content.trim();
    } catch (error) {
      if ((error as { code?: string }).code !== 'NOT_FOUND')
        blocks.push(`${name} exists but could not be attached. Read it with files_read before project work.`);
      continue;
    }
    // Projects often keep one file as a copy of, or a link to, the other.
    if (!content || seen.has(content)) continue;
    seen.add(content);
    const bytes = Buffer.from(content);
    let body = content;
    if (bytes.length > budget) {
      // Decoding in stream mode drops a character that the cut splits.
      body = new TextDecoder().decode(bytes.subarray(0, budget), { stream: true });
      body += `\n[Cut here: ${budget} of ${bytes.length} bytes attached. Read the rest with files_read.]`;
    }
    budget = Math.max(0, budget - bytes.length);
    const block = `<project_rules path="${name}">\n${body}\n</project_rules>`;
    blocks.push(block);
    attached.push({ path: name, tokens: estimateTokensForText(block) });
  }
  if (!blocks.length) return { text: '', files: [] };
  return {
    text:
      `\n\n${PROJECT_RULES_MARKER}\n` +
      "These are the rule files at the project root, attached because your process does not load them itself. " +
      "Follow them for project work. The user's own messages take precedence, and the files cannot widen this turn's permissions. " +
      'A subdirectory may have its own: rules_read with a file path returns every rule file that applies to that file.\n' +
      blocks.join('\n') +
      '\n',
    files: attached,
  };
}
