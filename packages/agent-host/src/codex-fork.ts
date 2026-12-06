import { forkUnavailable } from './native-fork.ts';
import { readCodexAppServerSchema, type CodexSchemaOptions } from './codex-schema.ts';

export interface CodexThreadToolSupport {
  resume_dynamic_tools: boolean;
  fork_dynamic_tools: boolean;
}

/** Older servers retain their original catalog. Query the installed protocol
 * without sending speculative fields to a real thread. */
export async function codexThreadToolSupport(options: CodexSchemaOptions): Promise<CodexThreadToolSupport> {
  try {
    const schema = await readCodexAppServerSchema(options);
    return {
      resume_dynamic_tools: !!schema.resume?.properties?.dynamicTools,
      fork_dynamic_tools: !!schema.fork?.properties?.dynamicTools,
    };
  } catch {
    options.signal?.throwIfAborted();
    return { resume_dynamic_tools: false, fork_dynamic_tools: false };
  }
}

/** Older app servers may ignore unknown fields: prove the exact cut first. */
export async function assertCodexForkSupport(options: CodexSchemaOptions & {boundary?: 'after'}): Promise<void> {
  try {
    const schema = await readCodexAppServerSchema(options);
    if (!(options.boundary === 'after' ? schema.fork?.properties?.lastTurnId : schema.fork?.properties?.beforeTurnId) ||
        !schema.fork?.properties?.deferGoalContinuation ||
        !JSON.stringify(schema.client).includes('"thread/fork"')) forkUnavailable();
  } catch {
    options.signal?.throwIfAborted();
    forkUnavailable('The installed Codex app server does not expose exact history forks.');
  }
}
