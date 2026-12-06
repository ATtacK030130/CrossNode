import { randomBytes } from 'node:crypto';
import { hasCrossnodePromptContext, normalizeNativeTitle, MAX_NATIVE_TITLE_LENGTH } from './native-title.ts';

type Event = Record<string, any>;
type FilterResult = { events: Event[]; title?: string };
type Pending = { start: Event; deltas: Event[]; prefixText: string; marked: boolean };

/** A resumed Codex thread can have an immutable tool list. Only an explicitly
 * marked commentary item in the requesting turn may supply its missing title. */
export class CodexTitleCommentary {
  private readonly prefix = '[CrossnodeTitle:' + randomBytes(16).toString('hex') + '] ';
  readonly instruction = 'For this turn only, give this unnamed conversation a concise title describing the user\'s task in their language. ' +
    'Avoid credentials, private identifiers and environment instructions. Send one separate commentary message starting with the exact prefix "' +
    this.prefix + '", followed by only the title on the same line. Then answer normally. Never repeat the marker in later turns.';

  private pending = new Map<string, Pending>();
  private reported = new Set<string>();
  private selected = false;

  private markedItem(item: Event | undefined) {
    if (item?.type !== 'agentMessage' || item.phase !== 'commentary' || typeof item.text !== 'string' ||
        !item.text.startsWith(this.prefix)) return;
    const [line, ...lines] = item.text.slice(this.prefix.length).split(/\r\n|\r|\n/);
    const body = lines.join('\n').trimStart();
    const name = line.trim();
    const title = !body && [...name].length <= MAX_NATIVE_TITLE_LENGTH && !hasCrossnodePromptContext(name)
      ? normalizeNativeTitle(name) : null;
    return { title, body };
  }

  private select(title: string | null): string | undefined {
    if (!title || this.selected) return;
    this.selected = true;
    return title;
  }

  // Some consumers project deltas; others use the authoritative completed
  // snapshot. Publish the remaining prose to both when it shared the title item.
  private bodyEvents(params: Event, item: Event, text: string): Event[] {
    if (!text) return [];
    const { item: _item, ...scope } = params;
    return [
      { method: 'item/started', params: { ...scope, item: { ...item, text: '' } } },
      { method: 'item/agentMessage/delta', params: { ...scope, itemId: item.id, delta: text } },
      { method: 'item/completed', params: { ...scope, item: { ...item, text } } },
    ];
  }

  filter(message: Event): FilterResult {
    const { method, params } = message;
    if (method === 'turn/completed') return this.finish(message);
    const item = params?.item;
    const id = item?.id ?? params?.itemId;
    if (typeof id !== 'string') return { events: [message] };

    const initial = item?.text ?? '';
    if (method === 'item/started' && item?.type === 'agentMessage' && (item.phase == null || item.phase === 'commentary') &&
        typeof initial === 'string' && (this.prefix.startsWith(initial) || initial.startsWith(this.prefix))) {
      const marked = initial.startsWith(this.prefix);
      this.pending.set(id, { start: message, deltas: [], prefixText: marked ? '' : initial, marked });
      return { events: [] };
    }
    const pending = this.pending.get(id);
    if (method === 'item/agentMessage/delta' && pending && typeof params.delta === 'string') {
      if (pending.marked || !params.delta) return { events: [] };
      const text = pending.prefixText + params.delta;
      if (text.startsWith(this.prefix)) {
        pending.marked = true;
        pending.deltas.length = 0;
      } else if (this.prefix.startsWith(text)) {
        pending.prefixText = text;
        pending.deltas.push(message);
      } else {
        this.pending.delete(id);
        return { events: [pending.start, ...pending.deltas, message] };
      }
      return { events: [] };
    }
    if (method === 'item/completed' && item?.type === 'agentMessage') {
      this.pending.delete(id);
      const marked = this.markedItem(item);
      if (marked) {
        this.reported.add(id);
        return { events: this.bodyEvents(params, item, marked.body), title: this.select(marked.title) };
      }
      if (pending?.marked) return { events: this.bodyEvents(params, item, item.text) };
      return { events: pending ? [pending.start, ...pending.deltas, message] : [message] };
    }
    return { events: [message] };
  }

  private finish(message: Event): FilterResult {
    const turn = message.params?.turn;
    const events: Event[] = [];
    let title: string | undefined;
    if (Array.isArray(turn?.items)) {
      const items = turn.items.flatMap((item: Event) => {
        const marked = this.markedItem(item);
        if (!marked) return [item];
        this.pending.delete(item.id);
        if (!this.reported.has(item.id)) {
          events.push(...this.bodyEvents({ threadId: message.params.threadId, turnId: turn.id }, item, marked.body));
          if (turn.status === 'completed') title ??= this.select(marked.title);
        }
        return marked.body ? [{ ...item, text: marked.body }] : [];
      });
      message = { ...message, params: { ...message.params, turn: { ...turn, items } } };
    }
    for (const held of this.pending.values()) {
      if (!held.marked) events.push(held.start, ...held.deltas);
    }
    this.pending.clear();
    events.push(message);
    return { events, ...(title ? { title } : {}) };
  }
}
