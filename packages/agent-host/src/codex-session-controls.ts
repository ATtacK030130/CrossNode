import { readCodexAppServerSchema, type CodexSchemaOptions } from './codex-schema.ts';

export interface CodexSessionCapabilities {
  compact: boolean;
  plan: boolean;
  native_goal_metadata: boolean;
  /** Native continuation runs only inside an explicitly authorized Host goal. */
  native_goal_autocontinue: boolean;
}

const unavailable = (): CodexSessionCapabilities => ({
  compact: false, plan: false, native_goal_metadata: false, native_goal_autocontinue: false,
});

/** Read on demand, sharing the selected installation's schema with thread controls. */
export async function codexSessionCapabilities(options: CodexSchemaOptions): Promise<CodexSessionCapabilities> {
  try {
    const {client, turn, compact, goal} = await readCodexAppServerSchema(options);
    const methods = JSON.stringify(client);
    const modes = turn?.definitions?.ModeKind?.enum;
    return {
      compact: methods.includes('"thread/compact/start"') && !!compact?.properties?.threadId,
      plan: methods.includes('"collaborationMode/list"') && !!turn?.properties?.collaborationMode
        && Array.isArray(modes) && modes.includes('plan') && modes.includes('default')
        && !!turn?.definitions?.Settings?.properties?.developer_instructions,
      native_goal_metadata: ['thread/goal/set', 'thread/goal/get', 'thread/goal/clear'].every(method => methods.includes('"' + method + '"'))
        && !!goal?.properties?.origin && !!goal?.properties?.status,
      native_goal_autocontinue: ['thread/goal/set','thread/goal/get','thread/goal/clear','turn/interrupt'].every(method=>methods.includes('"'+method+'"'))
        && !!goal?.properties?.origin && !!goal?.properties?.status,
    };
  } catch {
    options.signal?.throwIfAborted();
    return unavailable();
  }
}

export async function codexThreadListAncestorSupport(options: CodexSchemaOptions): Promise<boolean> {
  try {
    const { client, threadList } = await readCodexAppServerSchema(options);
    return JSON.stringify(client).includes('"thread/list"') && !!threadList?.properties?.ancestorThreadId;
  } catch {
    options.signal?.throwIfAborted();
    return false;
  }
}

export function codexControlUnavailable(action: string): never {
  throw Object.assign(new Error('The installed Codex app server does not support ' + action + '.'),
    { code: 'SESSION_CONTROL_UNSUPPORTED' });
}
