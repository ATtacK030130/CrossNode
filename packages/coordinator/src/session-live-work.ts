import { namedToolActivity, type SessionActivity, type SessionActivityPhase } from './session-activity.ts';

type Rec = Record<string, any>;
type Work = { phase: SessionActivityPhase; tool: string | null };
const record = (value: unknown): Rec => value && typeof value === 'object' && !Array.isArray(value) ? value as Rec : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';

/** Shown elsewhere (the question card, the plan), so they are not work of their own. */
const NOT_WORK = /^(?:Run )?(?:AskUserQuestion|ask_question|ask_user_question|request_user_input|TodoWrite|TodoRead|todowrite|todo_write|TaskCreate|TaskUpdate|TaskList|TaskGet|update_steps)$/;
const ACP_KIND: Record<string, SessionActivityPhase> = {
  read: 'reading', search: 'searching', edit: 'editing', delete: 'editing', move: 'editing', execute: 'running_command', fetch: 'browsing',
};
const CODEX_ITEM: Record<string, SessionActivityPhase> = {
  commandExecution: 'running_command', fileChange: 'editing', mcpToolCall: 'running_command', webSearch: 'searching', imageView: 'reading',
};

/** An open call is work whatever its name says; a tool nobody knows is simply running. */
function toolWork(name: string, kind?: unknown): Work {
  const known = namedToolActivity(name.replace(/^mcp_crossnode_/, ''));
  if (known) return { phase: known.phase, tool: known.tool };
  return { phase: ACP_KIND[text(kind)] ?? 'running_command', tool: null };
}

/**
 * What each running session has in hand right now, for the glyph in the conversation list.
 *
 * `session.activity` follows the model's stream: it falls back to `waiting_model` when Claude has finished
 * writing a call, although the tool only starts then, and it has no word for Codex's own commands. The
 * transcript goes by the calls that have no result yet, and so does this. It is display data: nothing is
 * stored, tool input is never kept, and a session it has not seen simply has no open call.
 */
export class SessionLiveWork {
  private open = new Map<string, Map<string, Work>>();

  observe(sessionId: string, kind: string, payload: unknown): void {
    if (kind === 'message.delta' || kind === 'reasoning.delta' || kind === 'stream.event') return;
    if (kind === 'turn.finished' || /^session\.(?:succeeded|failed|cancelled|unknown|cleaned_up)$/.test(kind)) {
      this.open.delete(sessionId);
      return;
    }
    const native = record(record(payload).native), params = record(native.params);
    const begin = (id: unknown, work: Work) => {
      if (!text(id)) return;
      const calls = this.open.get(sessionId) ?? new Map<string, Work>();
      this.open.set(sessionId, calls);
      calls.set(text(id), work);
    };
    const end = (id: unknown) => {
      const calls = this.open.get(sessionId);
      if (calls?.delete(text(id)) && !calls.size) this.open.delete(sessionId);
    };

    // Claude. A subagent's own calls belong to the call that started it.
    if ((native.type === 'assistant' || native.type === 'user') && !native.parent_tool_use_id && Array.isArray(native.message?.content)) {
      for (const value of native.message.content) {
        const block = record(value), name = text(block.name);
        if (block.type === 'tool_use' && !NOT_WORK.test(name)) begin(block.id, toolWork(name));
        else if (block.type === 'tool_result') end(block.tool_use_id);
      }
      return;
    }
    switch (native.method) {
      case 'item/tool/call':
      case 'crossnode/toolResult': {
        // The receipt repeats both identities of its request.
        const rpc = native.method === 'item/tool/call' ? native.id : params.request_id;
        const id = text(params.callId) || (rpc === undefined || rpc === null ? '' : 'rpc:' + rpc);
        if (native.method === 'crossnode/toolResult') end(id);
        else if (!NOT_WORK.test(text(params.tool).replace(/^crossnode_/, ''))) begin(id, toolWork(text(params.tool)));
        return;
      }
      case 'item/started':
      case 'item/completed': {
        // Crossnode's own tools (dynamicToolCall) are followed through their request and receipt.
        const item = record(params.item), phase = CODEX_ITEM[text(item.type)];
        if (!phase) return;
        if (native.method === 'item/completed') end(item.id);
        else begin(item.id, { phase, tool: null });
        return;
      }
      case 'session/update': {
        const update = record(params.update);
        if (native.crossnode?.replay === true || !['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) return;
        if (['completed', 'failed', 'cancelled'].includes(update.status)) return end(update.toolCallId);
        // Later updates may leave out the name and the kind; the call keeps what it was announced as.
        const raw = record(update.rawInput), name = text(raw.tool_name) || text(update.name) || text(update.title);
        if (NOT_WORK.test(name)) return;
        const known = this.open.get(sessionId)?.get(text(update.toolCallId)), work = toolWork(name, update.kind);
        if (known ? work.tool || work.phase !== 'running_command'
          // A bare update about a call that already ended does not open it again.
          : update.sessionUpdate === 'tool_call' || update.status) begin(update.toolCallId, work);
        return;
      }
      case 'session.event': {
        const event = record(params.event), data = record(event.data);
        if (event.type === 'tool/call' && !NOT_WORK.test(text(data.name))) begin(data.callId, toolWork(text(data.name)));
        else if (event.type === 'tool/result') {
          const message = record(data.message);
          end(message.toolCallId);
          end(record(message.source).callId);
        }
      }
    }
  }

  /** Waiting for the owner comes first, because the call that asked is still open; then the call that started last. */
  read(sessionId: string, activity: Pick<SessionActivity, 'phase' | 'tool'> | undefined): Work | null {
    const last = [...this.open.get(sessionId)?.values() ?? []].at(-1);
    if (last && activity?.phase !== 'waiting_input' && activity?.phase !== 'waiting_approval') return last;
    return activity ? { phase: activity.phase, tool: activity.tool } : null;
  }
}
