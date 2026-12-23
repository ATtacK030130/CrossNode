import type { DatabaseSync } from 'node:sqlite';
import { hash } from '../../p0-host/src/hash.ts';
import type { NativeForkSpec } from '../../agent-host/src/native-fork.ts';
import type { MaterializedFork } from './conversation-forks.ts';
import { nativeIdentityConflict } from './session-recovery.ts';

type Provider = 'codex' | 'claude' | 'dsh' | 'antigravity' | 'minimax' | 'zcode' | 'grok' | 'pi';
type Rec = Record<string, any>;
const record = (value: unknown): value is Rec =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const nativeId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  !/[\x00-\x1f\x7f]/.test(value);
const promptText = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const texts = value.filter(
    (block) => record(block) && block.type === 'text' && typeof block.text === 'string',
  );
  return texts.length ? texts.map((block) => block.text).join('') : undefined;
};

/** Exact native anchors only; similarity, timestamps and frontend text are never used. */
export function sessionForkAnchor(
  db: DatabaseSync,
  sessionId: string,
  provider: Provider,
  sourceNativeId: string,
  expectedPrompt: string,
  boundary?: 'after',
): NativeForkSpec | null {
  if (provider === 'minimax' || provider === 'zcode' || provider === 'pi') return null;
  if ((provider === 'antigravity' || provider === 'grok') && boundary !== 'after') return null;
  const expectedHash = hash(expectedPrompt);
  const events = db
    .prepare('SELECT payload_json FROM session_events WHERE session_id=? ORDER BY seq')
    .all(sessionId);
  const natives: Rec[] = [];
  for (const row of events) {
    try {
      const payload = JSON.parse(String(row.payload_json));
      if (record(payload?.native)) natives.push(payload.native);
    } catch {
      /* A damaged historic event is not an anchor. */
    }
  }
  const source = { source_native_session_id: sourceNativeId, ...(boundary ? { boundary } : {}) };
  const recorded = natives
    .filter(
      (native) =>
        native.method === 'crossnode/promptAnchor' &&
        native.params?.provider === provider &&
        native.params?.native_session_id === sourceNativeId,
    )
    .map((native) => native.params);
  // Attachment/extension context can make the reconstructed prompt hash differ
  // from the hash recorded when the prompt was sent. A session normally has one
  // prompt anchor, so fall back to it only when it is unambiguous.
  const exact = recorded.filter((anchor) => anchor.prompt_sha256 === expectedHash);
  const anchors = exact.length ? exact : recorded;
  const anchored: NativeForkSpec[] = [];
  for (const anchor of anchors) {
    if (provider === 'codex' && nativeId(anchor.turn_id))
      anchored.push({ ...source, before_turn_id: anchor.turn_id });
    if ((provider === 'claude' || provider === 'antigravity' || provider === 'grok') && nativeId(anchor.message_id))
      anchored.push({ ...source, before_message_id: anchor.message_id });
    if (
      provider === 'dsh' &&
      Number.isSafeInteger(anchor.event_sequence) &&
      anchor.event_sequence >= 0
    )
      anchored.push({ ...source, before_event_sequence: anchor.event_sequence });
  }
  const uniqueAnchored = new Map(anchored.map((value) => [JSON.stringify(value), value]));
  if (uniqueAnchored.size === 1) return [...uniqueAnchored.values()][0];
  if (uniqueAnchored.size > 1) return null;
  if (provider === 'codex') {
    const turns = natives
      .filter(
        (native) =>
          native.method === 'turn/started' &&
          native.params?.threadId === sourceNativeId &&
          nativeId(native.params?.turn?.id),
      )
      .map((native) => String(native.params.turn.id));
    const unique = new Set(turns);
    return unique.size === 1 ? { ...source, before_turn_id: [...unique][0] } : null;
  }
  if (provider === 'dsh') {
    const candidates = natives.flatMap((native) => {
      const event =
        native.method === 'session.event' && native.params?.sessionId === sourceNativeId
          ? native.params?.event
          : null;
      if (
        event?.type !== 'agent/inbox/spliced' ||
        !Number.isSafeInteger(event.seq) ||
        event.seq < 0 ||
        !Array.isArray(event.data?.inserted)
      )
        return [];
      return event.data.inserted.some(
        (message: unknown) =>
          record(message) &&
          (message.role === 'user' || message.source?.kind === 'user') &&
          promptText(message.content) === expectedPrompt,
      )
        ? [Number(event.seq)]
        : [];
    });
    const unique = new Set(candidates);
    return unique.size === 1 ? { ...source, before_event_sequence: [...unique][0] } : null;
  }
  // Older Claude adapters omitted echoed UUIDs. The node-local SDK helper must
  // prove a unique full-prompt hash before making a fork, otherwise it rejects.
  return { ...source, expected_prompt_sha256: expectedHash };
}

/** The CLI answered that this cut cannot be made; the same request would only be refused again. */
const refusedForks = new Set([
  'NATIVE_FORK_UNAVAILABLE', 'NATIVE_FORK_UNSUPPORTED', 'NATIVE_FORK_REJECTED', 'CONVERSATION_FORK_UNAVAILABLE',
]);

/**
 * A branch message can be interrupted before its own native ID is observed. Its accepted
 * launch still names the source and cut, or the child session already created for it, so the
 * next owner message can repeat exactly that. `native_session_id` identifies the evidence
 * (the source, or the materialized child); a fork source itself must never be resumed.
 */
export function interruptedFork(db: DatabaseSync, sessionId: string): {
  native_session_id: string;
  fork_from?: { session_id: string; boundary?: 'after' };
  materialized_fork?: MaterializedFork;
} | null {
  try {
    const row = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(sessionId);
    if (!row || row.native_session_id || !['unknown', 'failed', 'cancelled'].includes(String(row.status))) return null;
    const request = JSON.parse(String(row.request_json));
    if (!request.fork_from === !request.materialized_fork || request.resume_from) return null;
    const result = JSON.parse(String(row.result_json ?? '{}'));
    if (nativeIdentityConflict(result) ||
        [result?.error?.code, result?.error?.underlying_code].some((code) => refusedForks.has(code))) return null;
    const turn = db.prepare('SELECT conversation_id,context_reset,context_json FROM conversation_turns WHERE id=?').get(sessionId);
    if (!turn || turn.context_reset) return null;
    const context = turn.context_json ? JSON.parse(String(turn.context_json)) : request;
    const fork = request.fork_from, child = request.materialized_fork;
    if (context.resume_from || context.new_context ||
        context.fork_from?.session_id !== fork?.session_id || context.fork_from?.boundary !== fork?.boundary ||
        context.materialized_fork?.source_session_id !== child?.source_session_id ||
        context.materialized_fork?.native_session_id !== child?.native_session_id ||
        context.materialized_fork?.runtime_directory !== child?.runtime_directory) return null;
    const sourceId = String(fork?.session_id ?? child.source_session_id);
    const source = db.prepare('SELECT * FROM agent_sessions WHERE id=?').get(sourceId);
    if (!source?.native_session_id || !['succeeded', 'failed', 'cancelled'].includes(String(source.status)) ||
        source.project_id !== row.project_id || source.node_id !== row.node_id || source.provider !== row.provider ||
        child?.native_session_id === source.native_session_id ||
        !conversationForkSourceAllowed(db, sessionId, sourceId)) return null;
    const branch = db.prepare(`SELECT b.path_json FROM conversation_branch_heads h
      JOIN conversation_branches b ON b.id=h.branch_id AND b.conversation_id=h.conversation_id
      WHERE h.conversation_id=?`).get(turn.conversation_id as string);
    const path: string[] = branch ? JSON.parse(String(branch.path_json)) : [];
    const start = path.indexOf(sourceId);
    if (start >= 0 && path.slice(start + 1, path.indexOf(sessionId) + 1).some((id) =>
      db.prepare('SELECT context_reset FROM conversation_turns WHERE id=?').get(id)?.context_reset)) return null;
    return child
      ? { native_session_id: child.native_session_id, materialized_fork: child }
      : { native_session_id: String(source.native_session_id), fork_from: fork };
  } catch {
    return null;
  }
}

/** Cross-chat forks may only reuse turns that the child actually inherited. */
export function conversationForkSourceAllowed(
  db: DatabaseSync,
  targetSessionId: string,
  sourceSessionId: string,
): boolean {
  const target = db.prepare('SELECT conversation_id FROM conversation_turns WHERE id=?').get(targetSessionId);
  const source = db.prepare('SELECT conversation_id FROM conversation_turns WHERE id=?').get(sourceSessionId);
  if (!target || !source) return false;
  if (target.conversation_id === source.conversation_id) return true;
  // UNION also terminates malformed cyclic lineage without accepting unrelated chats.
  const ancestor = db.prepare(`WITH RECURSIVE ancestry(conversation_id) AS (
    SELECT source_conversation_id FROM conversation_forks WHERE conversation_id=?
    UNION
    SELECT f.source_conversation_id FROM conversation_forks f JOIN ancestry a ON f.conversation_id=a.conversation_id
  ) SELECT 1 FROM ancestry WHERE conversation_id=? LIMIT 1`).get(target.conversation_id, source.conversation_id);
  if (!ancestor) return false;
  // An edit removes its source from the selected path. Keep the immutable source
  // and earlier versions eligible so retrying that edit retains the same cut.
  return !!db.prepare(`SELECT 1 FROM conversation_branches b WHERE b.conversation_id=? AND (
    b.source_turn_id=? OR EXISTS(SELECT 1 FROM json_each(b.path_json) p WHERE p.value=?)
  ) LIMIT 1`).get(target.conversation_id, sourceSessionId, sourceSessionId);
}
