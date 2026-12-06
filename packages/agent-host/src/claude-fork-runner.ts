import { forkSession, getSessionMessages, getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
import { nativeForkSchema, promptSha256 } from './native-fork.ts';
import { claudeHistoryFromEntries } from './claude-fork-history.ts';
import {claudeForkError, claudeForkReasons, type ClaudeForkStage} from './claude-fork-protocol.ts';
import {ClaudeForkStore} from './claude-fork-store.ts';

/** Pure transcript management. This helper never launches Claude or invokes a model. */
let input = '';
for await (const chunk of process.stdin) {
  input += chunk;
  if (Buffer.byteLength(input) > 8192) process.exit(1);
}
let stage:ClaudeForkStage='reading_history';
const progress=(next:ClaudeForkStage)=>{stage=next;process.stdout.write(JSON.stringify({stage})+'\n');};
const abort=new AbortController(),stop=()=>abort.abort();
process.once('SIGTERM',stop);
let store:ClaudeForkStore|undefined;
try {
  const fork = nativeForkSchema.parse(JSON.parse(input).fork);
  progress('reading_history');
  store=await ClaudeForkStore.open(fork.source_native_session_id,abort.signal,value=>process.stdout.write(JSON.stringify(value)+'\n'));
  // This official metadata read is bounded to the file head/tail and sidecar;
  // preserve native title precedence without reading/parsing the full file twice.
  const info=await getSessionInfo(fork.source_native_session_id);
  const sdkOptions={sessionStore:store,...(info?.cwd?{dir:info.cwd}:{})};
  let messages = await getSessionMessages(fork.source_native_session_id, { includeSystemMessages: true,...sdkOptions });
  // If a future SDK stops honoring its alpha store contract, refuse before any
  // fork is attempted. Never silently fall back to an unbounded filesystem copy.
  if(store.loadCalls!==1)throw claudeForkError('history_read_failed',stage);
  abort.signal.throwIfAborted();
  if (fork.before_message_id && !messages.some(entry => entry.uuid === fork.before_message_id)) {
    // A recorded UUID remains valid even when SDK reads start at a later compact
    // boundary. Only exact UUIDs can take this path; never guess by prompt text.
    messages = claudeHistoryFromEntries(fork.source_native_session_id,fork.before_message_id,store.rawEntries(),fork.boundary) as typeof messages;
  }
  if (!messages.length || messages.length > 100000) throw claudeForkError('history_unavailable',stage);
  progress('locating_anchor');
  const matches = messages.flatMap((entry, index) => {
    if (entry.type !== 'user' || entry.parent_tool_use_id != null) return [];
    const message = entry.message as { role?: string; content?: unknown };
    if (message?.role !== 'user') return [];
    const text = typeof message.content === 'string' ? message.content : Array.isArray(message.content)
      ? message.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('') : '';
    if (fork.before_message_id ? entry.uuid !== fork.before_message_id
      : !fork.expected_prompt_sha256 || promptSha256(text) !== fork.expected_prompt_sha256) return [];
    if (fork.expected_prompt_sha256 && promptSha256(text) !== fork.expected_prompt_sha256) return [];
    return [index];
  });
  if (matches.length !== 1) throw claudeForkError(matches.length?'anchor_ambiguous':'anchor_not_found',stage);
  const index = matches[0];
  // Tool results are represented as user messages too. They belong to the same
  // native turn and must not truncate the selected assistant's work.
  const nextInput = fork.boundary === 'after' ? messages.findIndex((entry, at) => {
    if (at <= index || entry.type !== 'user' || entry.parent_tool_use_id != null) return false;
    const message = entry.message as { role?: string; content?: unknown };
    return message.role === 'user' && (typeof message.content === 'string' ||
      Array.isArray(message.content) && message.content.some(block => block?.type !== 'tool_result'));
  }) : -1;
  const retained = fork.boundary === 'after' ? (nextInput < 0 ? messages.length : nextInput) - 1 : index - 1;
  // A new empty context has no source messages to copy. Never fork including the replaced input.
  if (retained < 0) process.stdout.write(JSON.stringify({ empty: true }));
  else {
    const predecessor = messages[retained];
    progress('copying_history');
    const result = await forkSession(fork.source_native_session_id, { upToMessageId: predecessor.uuid,...sdkOptions,
      title:(info?.customTitle||info?.firstPrompt||'Forked session')+' (fork)' });
    abort.signal.throwIfAborted();
    if (result.sessionId === fork.source_native_session_id||store.publishedSessionId!==result.sessionId)
      throw claudeForkError('invalid_result',stage);
    process.stdout.write(JSON.stringify({ session_id: result.sessionId }));
  }
} catch (error) {
  // Source history, prompt text and SDK exceptions may carry credentials. Return no raw text.
  const proposed=(error as {reason?:any})?.reason;
  const reason=claudeForkReasons.includes(proposed)?proposed:(stage as ClaudeForkStage)==='copying_history'?'fork_copy_failed':'history_read_failed';
  process.stdout.write(JSON.stringify({error:{reason},stage})+'\n');
  process.exitCode = 1;
}finally{
  await store?.close();process.removeListener('SIGTERM',stop);
}
