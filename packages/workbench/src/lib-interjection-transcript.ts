import type { AssistantOutput } from '../../contracts/src/assistant-output.ts';
import type { Data } from './lib-api.ts';
import type { UserInputRecord } from '../../contracts/src/user-input.ts';

export type Interjection = Data<'conversations.interject'>;
export type ReplyInputAnchor = { id: string; offset: number; text?: string };
export type InterjectedReplyPart =
  | { kind: 'reply'; text: string; output?: AssistantOutput; render_text?: string; render_output?: AssistantOutput }
  | { kind: 'input'; item: Interjection; sequence?: number };
/** Collaborator calls sent while this reply was being written, at the recorded spot. */
export type ReplyCallAnchor = { id: string; created_at: string; anchor: NonNullable<Interjection['display_anchor']> };
export type ReplyTimelinePart = InterjectedReplyPart | { kind: 'question'; item: UserInputRecord; sequence?: number }
  | { kind: 'call'; item: { id: string; created_at: string }; sequence?: number };

/** Keep the mutation receipt visible while a slower list read catches up. */
export function mergeInterjectionReceipts(list: Interjection[], receipts: Interjection[]) {
  const records = new Map(receipts.map(item => [item.id, item]));
  for (const item of list) {
    const receipt = records.get(item.id);
    if (!receipt || item.updated_at > receipt.updated_at ||
      item.updated_at === receipt.updated_at && !(receipt.status === 'accepted' &&
        ['queued', 'dispatching'].includes(item.status))) records.set(item.id, item);
  }
  return [...records.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) ||
    (a.sequence !== undefined && b.sequence !== undefined ? a.sequence - b.sequence : 0) || a.id.localeCompare(b.id));
}

/** Text equality cannot correlate two independently submitted messages. */
function acceptedInput(id: string, sessionId: string, items: Interjection[]) {
  const accepted = items.filter(item => item.status === 'accepted' && item.delivery !== 'next_turn' &&
    (item.target_session_id === sessionId || item.delivered_session_id === sessionId));
  const exact = accepted.find(item => item.id === id);
  if (exact) return exact;
  const native = accepted.filter(item => item.native_message_id === id);
  return native.length === 1 ? native[0] : undefined;
}

/** Locate a table boundary using only the text present at submission, never its later growth. */
function tableAtOffset(text: string, offset: number): { offset: number; header: string } | null {
  const lines = text.slice(0, offset).split('\n');
  let position = 0;
  let previous: { text: string; start: number } | undefined;
  let fence: { marker: string; length: number } | undefined;
  let table: { header: string; body: number } | undefined;
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index], line = raw.replace(/\r$/, ''), last = index === lines.length - 1;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = { marker: marker[0], length: marker.length };
      else if (marker[0] === fence.marker && marker.length >= fence.length) fence = undefined;
      table = undefined; previous = undefined;
    } else if (!fence) {
      if (!last && previous?.text.includes('|') &&
        /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/.test(line) && line.includes('-')) {
        table = { header: text.slice(previous.start, position + raw.length + 1), body: position + raw.length + 1 };
      } else if (table && position >= table.body) {
        if (!line.trim() && last) return { offset, header: table.header };
        if (!line.trim() || !line.includes('|')) table = undefined;
        else if (last) {
          // A partially generated row stays together after the bubble. A closed row may end without a newline.
          const complete = /(?<!\\)\|\s*$/.test(line);
          return { offset: complete ? offset : position, header: table.header };
        }
      }
      previous = /^ {4}|^\s*>/.test(line) ? undefined : { text: line, start: position };
    }
    position += raw.length + (last ? 0 : 1);
  }
  return table ? { offset, header: table.header } : null;
}

/**
 * Where a recorded submission position falls in the current output. A retracted attempt or evicted
 * history falls back to a recorded predecessor; null while it cannot be placed yet.
 */
function displayPoint(output: AssistantOutput, anchor: NonNullable<Interjection['display_anchor']>): { message: number; offset: number } | null {
  let message = anchor.message_id === null ? -1 : output.messages.findIndex(entry => entry.id === anchor.message_id);
  let offset = anchor.offset;
  if (!Number.isInteger(offset) || offset < 0 || anchor.message_id === null && offset !== 0) return null;
  if (message < 0 && anchor.message_id !== null) {
    if (output.rebuilding) return null;
    // Only recorded predecessors may replace it; no surviving predecessor means before the remaining output.
    const previous = [...(anchor.previous ?? [])].reverse().find(point =>
      Number.isInteger(point.offset) && point.offset >= 0 && output.messages.some(entry => entry.id === point.message_id));
    message = previous ? output.messages.findIndex(entry => entry.id === previous.message_id) : -1;
    offset = previous?.offset ?? 0;
  }
  if (message >= 0 && offset > output.messages[message].text.length) {
    if (output.rebuilding) return null;
    offset = output.messages[message].text.length;
  }
  return { message, offset: message < 0 ? 0 : tableAtOffset(output.messages[message].text, offset)?.offset ?? offset };
}

/** Display-only continuation headers keep divided tables valid; raw reply text remains untouched. */
function tableContinuation(text: string, from: number, fragment: string): string {
  if (!from || !fragment) return fragment;
  const table = tableAtOffset(text, from);
  const body = fragment.replace(/^\r?\n/, '');
  return table && body.split('\n', 1)[0].includes('|') ? table.header + body : fragment;
}

/** Submission display positions and native read positions are distinct recorded facts. */
type ReplyTimelineInput = {
  text: string;
  output?: AssistantOutput;
  anchors?: ReplyInputAnchor[];
  items: Interjection[];
  sessionId: string;
};
export function interjectedReplyParts(input: ReplyTimelineInput): InterjectedReplyPart[] {
  return replyTimelineParts(input) as InterjectedReplyPart[];
}

/** Questions keep their original read point after they are answered, just like confirmed input. */
export function replyTimelineParts({ text, output, anchors, items, sessionId, questions = [], calls = [] }: ReplyTimelineInput & {
  questions?: UserInputRecord[];
  calls?: ReplyCallAnchor[];
}): ReplyTimelinePart[] {
  const used = new Set<string>();
  const ownedQuestions = questions.filter(question => question.session_id === sessionId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  if (output?.version === 1) {
    const points: Array<{message: number; offset: number; sequence?: number; submission?: number; part: Exclude<ReplyTimelinePart, {kind: 'reply'}>}> = [];
    for (const item of items) {
      const anchor = item.display_anchor;
      if (!anchor || anchor.session_id !== sessionId || item.target_session_id !== sessionId ||
        item.delivery === 'next_turn' || used.has(item.id)) continue;
      const point = displayPoint(output, anchor);
      if (!point) continue;
      used.add(item.id);
      points.push({ ...point, sequence: anchor.event_sequence ?? undefined, submission: item.sequence, part: { kind: 'input', item } });
    }
    for (const call of calls) {
      if (call.anchor.session_id !== sessionId) continue;
      const point = displayPoint(output, call.anchor);
      if (point) points.push({ ...point, sequence: call.anchor.event_sequence ?? undefined, part: { kind: 'call', item: { id: call.id, created_at: call.created_at } } });
    }
    points.push(...(output.input_anchors ?? [])
      .flatMap(anchor => {
        const message = anchor.message_id === null ? -1 : output.messages.findIndex(item => item.id === anchor.message_id);
        if ((message < 0 && anchor.message_id !== null) || !Number.isInteger(anchor.offset) ||
          anchor.offset < 0 || anchor.offset > (message < 0 ? 0 : output.messages[message].text.length)) return [];
        const item = acceptedInput(anchor.id, sessionId, items);
        // A temporarily missing submission message can reappear during history rebuild.
        // Keep its recorded point instead of permanently replacing it with a later read point.
        if (!item || item.display_anchor || used.has(item.id)) return [];
        used.add(item.id);
        return [{ message, offset: anchor.offset, sequence: anchor.event_sequence, part: {kind: 'input' as const, item} }];
      }));
    for (const question of ownedQuestions) {
      const anchor = output.question_anchors?.find(anchor => anchor.id === question.id);
      const message = anchor?.message_id == null ? -1 : output.messages.findIndex(item => item.id === anchor.message_id);
      const valid = anchor && (message >= 0 || anchor.message_id === null) && Number.isInteger(anchor.offset) &&
        anchor.offset >= 0 && anchor.offset <= (message < 0 ? 0 : output.messages[message].text.length);
      // Historical records without a read point still precede this execution's answer,
      // never another turn or a global history drawer below the final response.
      points.push({message: valid ? message : -1, offset: valid ? anchor.offset : 0, sequence: valid ? anchor.event_sequence : undefined, part: {kind:'question', item: question}});
    }
    points.sort((a, b) => a.message - b.message || a.offset - b.offset ||
      (a.sequence !== undefined && b.sequence !== undefined ? a.sequence - b.sequence : 0) ||
      (a.submission !== undefined && b.submission !== undefined ? a.submission - b.submission : 0) ||
      (a.part.item.created_at ?? '').localeCompare(b.part.item.created_at ?? '') || a.part.item.id.localeCompare(b.part.item.id));
    if (!points.length) return [{ kind: 'reply', text, output }];
    const parts: ReplyTimelinePart[] = [];
    let start = { message: 0, offset: 0 };
    const slice = (end: { message: number; offset: number }, final: boolean) => {
      const rendered: AssistantOutput['messages'] = [];
      const messages = output.messages.flatMap((message, index) => {
        if (index < start.message || index > end.message) return [];
        const from = index === start.message ? start.offset : 0;
        const to = index === end.message ? end.offset : message.text.length;
        const keepAsyncQuestions = !!message.questions?.length && from === 0 && (to > from || message.text.length === 0);
        if (to <= from && !keepAsyncQuestions) return [];
        const text = message.text.slice(from, to);
        const base = from > 0 && message.questions ? { ...message, questions: undefined } : message;
        rendered.push({ ...base, text: tableContinuation(message.text, from, text) });
        return [{ ...base, text }];
      });
      const fragment: AssistantOutput = {
        ...output, messages,
        final_message_id: messages.some(message => message.id === output.final_message_id) ? output.final_message_id : null,
        // Earlier fragments are partial views of this turn, not separate terminal replies.
        status: final ? output.status : 'streaming',
        images: final ? output.images : undefined,
        truncated: final && output.truncated,
        rebuilding: final ? output.rebuilding : undefined,
      };
      delete fragment.input_anchors;
      delete fragment.question_anchors;
      const continuation = rendered.some((message, index) => message.text !== messages[index].text);
      parts.push({ kind: 'reply', text: messages.map(message => message.text).join('\n\n'), output: fragment,
        ...(continuation ? { render_text: rendered.map(message => message.text).join('\n\n'),
          render_output: { ...fragment, messages: rendered } } : {}) });
    };
    for (const point of points) {
      const end = point.message < 0 ? { message: 0, offset: 0 } : point;
      slice(end, false);
      parts.push({ ...point.part, sequence: point.sequence });
      start = end;
    }
    slice({ message: output.messages.length, offset: 0 }, true);
    return parts;
  }
  const points = (anchors ?? []).flatMap(anchor => {
    const item = acceptedInput(anchor.id, sessionId, items);
    if (!item || used.has(item.id) || !Number.isInteger(anchor.offset) || anchor.offset < 0 || anchor.offset > text.length) return [];
    used.add(item.id);
    return [{ offset: anchor.offset, item }];
  }).sort((a, b) => a.offset - b.offset);
  const parts: ReplyTimelinePart[] = ownedQuestions.map(item => ({kind:'question',item}));
  let cursor = 0;
  for (const point of points) {
    parts.push({ kind: 'reply', text: text.slice(cursor, point.offset) }, { kind: 'input', item: point.item });
    cursor = point.offset;
  }
  parts.push({ kind: 'reply', text: text.slice(cursor) });
  return parts;
}

export function renderedInterjectionIds(replies: Iterable<ReplyTimelinePart[]>) {
  return new Set([...replies].flatMap(parts => parts.flatMap(part => part.kind === 'input' ? [part.item.id] : [])));
}

/** Call batches already placed inside a reply; the rest are shown after it. */
export function renderedCallBatchIds(parts: ReplyTimelinePart[]) {
  return new Set(parts.flatMap(part => part.kind === 'call' ? [part.item.id] : []));
}

export interface TailOrphanWindow {
  /** Whether the initial message page has loaded (`messages.data !== undefined`). */
  messagesLoaded: boolean;
  /** Currently loaded turn IDs (the loaded contiguous tail page(s)). */
  loadedTurnIds: ReadonlySet<string>;
  /** True when earlier pages exist before `earliestLoadedCreatedAt`. */
  hasEarlierTurns: boolean;
  /** `created_at` of the earliest loaded turn (`turns[0]?.created_at`). */
  earliestLoadedCreatedAt?: string;
  /** `created_at` of the latest loaded turn (`turns.at(-1)?.created_at`). */
  latestLoadedCreatedAt?: string;
  /** Turn IDs known to be at the live tail even if not yet present in `turns`. */
  liveTailTurnIds?: ReadonlySet<string>;
}

function isEarlierUnloadedItem(
  createdAt: string,
  anchorTurnIds: ReadonlyArray<string | null | undefined>,
  window: TailOrphanWindow,
): boolean {
  if (!window.hasEarlierTurns || !window.loadedTurnIds.size) return false;
  if (window.liveTailTurnIds && anchorTurnIds.some((id) => !!id && window.liveTailTurnIds!.has(id))) {
    return false;
  }
  const earliestMs = window.earliestLoadedCreatedAt ? Date.parse(window.earliestLoadedCreatedAt) : NaN;
  const latestMs = window.latestLoadedCreatedAt ? Date.parse(window.latestLoadedCreatedAt) : NaN;
  const itemMs = Date.parse(createdAt);
  if (Number.isFinite(itemMs) && Number.isFinite(latestMs) && itemMs > latestMs) return false;
  if (Number.isFinite(itemMs) && Number.isFinite(earliestMs) && itemMs <= earliestMs) return true;
  return anchorTurnIds.some((id) => !!id);
}

/**
 * Settled interjections that belong in the transcript tail (below all loaded turns).
 * Excludes items owned by a loaded turn, promoted `next_turn` items whose turn is on an earlier
 * unloaded page, and historical interjections anchored to earlier unloaded turns.
 */
export function tailOrphanInterjections(
  settled: readonly Interjection[],
  window: TailOrphanWindow,
): Interjection[] {
  if (!window.messagesLoaded) return [];
  return settled.filter((item) => {
    if (item.target_session_id && window.loadedTurnIds.has(item.target_session_id)) return false;
    if (item.delivered_session_id && window.loadedTurnIds.has(item.delivered_session_id)) return false;
    if (isEarlierUnloadedItem(item.created_at, [item.target_session_id, item.delivered_session_id], window)) {
      return false;
    }
    return true;
  });
}
