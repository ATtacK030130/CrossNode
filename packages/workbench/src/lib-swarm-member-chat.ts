import type { SessionEvent } from '../../client/src/index.ts';
import { extractLiveTextDelta } from './lib-live-stream.ts';
import type { Step } from './lib-steps.ts';
import type { SwarmBoardMessage } from './lib-swarm.ts';

export const MEMBER_TRANSCRIPT_MAX_CHARS = 200_000;

export interface MemberTurnInput {
  board_from_seq: number;
  board_to_seq: number;
  prompt_text: string;
  truncated: boolean;
}

export interface ParsedTurnDirective {
  seq: number;
  sender: string;
  isOwner: boolean;
  kind: string;
  priority: string;
  mentions: string[];
  replyToSeq: number | null;
  createdAt: string | null;
  body: string;
  folded: boolean;
  truncated: boolean;
}

export interface ParsedTurnInput {
  hasEnvelope: boolean;
  fromSeq: number | null;
  toSeq: number | null;
  directives: ParsedTurnDirective[];
  plainText: string | null;
}

export interface MemberReplyAccumulator {
  prompt: MemberTurnInput | null;
  streamText: string;
  usedStreamDeltas: boolean;
  sawStructuralSinceDelta: boolean;
  fallbackOrder: string[];
  fallbackByKey: Map<string, string>;
  truncated: boolean;
  after: number;
}

export interface MemberInterjectionItem {
  message: SwarmBoardMessage;
  delivered: boolean;
}

export interface MemberLiveActivity {
  kind: 'thinking' | 'tool';
  label: string;
  detail?: string;
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&amp;/g, '&');
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_][\w:-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2]);
  }
  return attrs;
}

function parseOptionalInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function splitMentions(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function isOwnerSender(sender: string): boolean {
  return sender === '' || sender === 'host_system' || sender === 'owner';
}

function extractPostBody(inner: string): { body: string; truncated: boolean } {
  const systemMatch = /<system>([\s\S]*?)<\/system>/i.exec(inner);
  if (systemMatch) {
    return { body: decodeXmlEntities(systemMatch[1]).trim(), truncated: false };
  }
  const bodyMatch = /<body>([\s\S]*?)<\/body>/i.exec(inner);
  if (bodyMatch) {
    return { body: decodeXmlEntities(bodyMatch[1]).trim(), truncated: false };
  }
  // Gracefully capture a truncated trailing <system> or <body> tag cut at the 32 KiB turn_input cap.
  const openTagMatch = /<(system|body)>([\s\S]*)$/i.exec(inner);
  if (openTagMatch) {
    return { body: decodeXmlEntities(openTagMatch[2]).trim(), truncated: true };
  }
  return { body: decodeXmlEntities(inner).trim(), truncated: false };
}

/**
 * Extracts readable per-turn instructions from `swarm.turn_input`'s `prompt_text`,
 * stripping the `<swarm_protocol>` / `<swarm_board_delta>` XML envelope while
 * keeping the raw prompt available for expandable inspection.
 */
export function parseTurnInputPrompt(promptText: string): ParsedTurnInput {
  const deltaOpen = /<swarm_board_delta\b([^>]*)>/i.exec(promptText);
  if (!deltaOpen) {
    const stripped = promptText
      .replace(/<swarm_protocol\b[\s\S]*?<\/swarm_protocol>/gi, '')
      .trim();
    return {
      hasEnvelope: /<swarm_protocol\b/i.test(promptText),
      fromSeq: null,
      toSeq: null,
      directives: [],
      plainText: stripped || promptText.trim() || null,
    };
  }

  const deltaAttrs = parseXmlAttrs(deltaOpen[1]);
  const fromSeq = parseOptionalInt(deltaAttrs.from_seq);
  const toSeq = parseOptionalInt(deltaAttrs.to_seq);

  const messagesMatch = /<messages>([\s\S]*?)(?:<\/messages>|$)/i.exec(
    promptText.slice(deltaOpen.index),
  );
  const messagesBody = messagesMatch ? messagesMatch[1] : '';
  const directives: ParsedTurnDirective[] = [];

  const tokenRe = /<post\b([^>]*)>([\s\S]*?)(?:<\/post>|$)|<folded_post\b([^>]*?)\/>/gi;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(messagesBody)) !== null) {
    if (match[3] !== undefined) {
      const attrs = parseXmlAttrs(match[3]);
      const sender = attrs.sender ?? '';
      directives.push({
        seq: parseOptionalInt(attrs.seq) ?? 0,
        sender,
        isOwner: isOwnerSender(sender),
        kind: attrs.kind ?? 'status_update',
        priority: attrs.priority ?? 'normal',
        mentions: splitMentions(attrs.mentions),
        replyToSeq: parseOptionalInt(attrs.reply_to_seq),
        createdAt: attrs.created_at ?? null,
        body: (attrs.preview ?? '').trim(),
        folded: true,
        truncated: false,
      });
      continue;
    }
    const attrs = parseXmlAttrs(match[1] ?? '');
    const rawInner = match[2] ?? '';
    const closed = match[0].toLowerCase().endsWith('</post>');
    const { body, truncated } = extractPostBody(rawInner);
    const sender = attrs.sender ?? '';
    directives.push({
      seq: parseOptionalInt(attrs.seq) ?? 0,
      sender,
      isOwner: isOwnerSender(sender),
      kind: attrs.kind ?? 'directive',
      priority: attrs.priority ?? 'normal',
      mentions: splitMentions(attrs.mentions),
      replyToSeq: parseOptionalInt(attrs.reply_to_seq),
      createdAt: attrs.created_at ?? null,
      body,
      folded: false,
      truncated: truncated || !closed,
    });
  }

  return {
    hasEnvelope: true,
    fromSeq,
    toSeq,
    directives,
    plainText: directives.length > 0 ? null : promptText.trim() || null,
  };
}

export function parseTurnInputPayload(payload: unknown): MemberTurnInput | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = payload as Record<string, unknown>;
  const text = typeof raw.prompt_text === 'string' ? raw.prompt_text : '';
  if (!text) return null;
  return {
    board_from_seq: typeof raw.board_from_seq === 'number' ? raw.board_from_seq : 0,
    board_to_seq: typeof raw.board_to_seq === 'number' ? raw.board_to_seq : 0,
    prompt_text: text,
    truncated: raw.truncated === true,
  };
}

export function createMemberReplyAccumulator(): MemberReplyAccumulator {
  return {
    prompt: null,
    streamText: '',
    usedStreamDeltas: false,
    sawStructuralSinceDelta: false,
    fallbackOrder: [],
    fallbackByKey: new Map(),
    truncated: false,
    after: 0,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractFallbackAssistantSnapshot(
  event: SessionEvent,
): { key: string; text: string } | null {
  const payload = asRecord(event.payload);
  if (!payload) return null;
  const native = asRecord(payload.native);
  // Claude non-streaming / settled `assistant` snapshot carrying text content blocks.
  if (native?.type === 'assistant') {
    const message = asRecord(native.message);
    const content = Array.isArray(message?.content) ? message.content : null;
    if (content) {
      const parts: string[] = [];
      for (const block of content) {
        const rec = asRecord(block);
        if (rec?.type === 'text' && typeof rec.text === 'string' && rec.text.length > 0) {
          parts.push(rec.text);
        }
      }
      if (parts.length > 0) {
        const key =
          (typeof message?.id === 'string' && message.id) ||
          (typeof native.uuid === 'string' && native.uuid) ||
          `seq:${event.sequence}`;
        return { key, text: parts.join('') };
      }
    }
  }
  // Codex completed agentMessage item fallback when deltas were not retained.
  if (native?.method === 'item/completed') {
    const params = asRecord(native.params);
    const item = asRecord(params?.item);
    if (
      item &&
      (item.type === 'agentMessage' || item.type === 'message') &&
      typeof item.text === 'string' &&
      item.text.length > 0
    ) {
      const key = typeof item.id === 'string' && item.id ? `codex:${item.id}` : `seq:${event.sequence}`;
      return { key, text: item.text };
    }
  }
  return null;
}

/**
 * Incrementally folds one session event into the member reply accumulator.
 * Ignores already-processed sequences so initial pagination and live SSE can
 * overlap safely without duplicating text.
 */
export function foldMemberReplyEvent(
  acc: MemberReplyAccumulator,
  sessionId: string,
  event: SessionEvent,
): boolean {
  if (event.sequence <= acc.after) return false;
  acc.after = event.sequence;

  if (event.kind === 'swarm.turn_input') {
    const parsed = parseTurnInputPayload(event.payload);
    if (parsed && !acc.prompt) {
      acc.prompt = parsed;
      return true;
    }
    return false;
  }

  const classified = extractLiveTextDelta(sessionId, event);
  if (classified.kind === 'delta') {
    acc.usedStreamDeltas = true;
    if (acc.streamText.length >= MEMBER_TRANSCRIPT_MAX_CHARS) {
      acc.truncated = true;
      return false;
    }
    const separator =
      acc.sawStructuralSinceDelta &&
      acc.streamText.length > 0 &&
      !acc.streamText.endsWith('\n') &&
      !classified.text.startsWith('\n')
        ? '\n\n'
        : '';
    acc.sawStructuralSinceDelta = false;
    const room = MEMBER_TRANSCRIPT_MAX_CHARS - acc.streamText.length;
    const addition = separator + classified.text;
    if (addition.length > room) {
      acc.streamText += addition.slice(0, room);
      acc.truncated = true;
    } else {
      acc.streamText += addition;
    }
    return true;
  }

  if (classified.kind === 'structural' && acc.usedStreamDeltas && acc.streamText.length > 0) {
    acc.sawStructuralSinceDelta = true;
  }

  if (!acc.usedStreamDeltas) {
    const fallback = extractFallbackAssistantSnapshot(event);
    if (fallback) {
      if (!acc.fallbackByKey.has(fallback.key)) {
        acc.fallbackOrder.push(fallback.key);
      }
      acc.fallbackByKey.set(fallback.key, fallback.text);
      return true;
    }
  }

  return false;
}

export function resolveMemberReplyText(acc: MemberReplyAccumulator): string {
  if (acc.usedStreamDeltas) return acc.streamText;
  if (acc.fallbackOrder.length === 0) return '';
  const joined = acc.fallbackOrder
    .map((key) => acc.fallbackByKey.get(key) ?? '')
    .filter(Boolean)
    .join('\n\n');
  if (joined.length > MEMBER_TRANSCRIPT_MAX_CHARS) {
    acc.truncated = true;
    return joined.slice(0, MEMBER_TRANSCRIPT_MAX_CHARS);
  }
  return joined;
}

/**
 * Picks which session to inspect for a Swarm member. Automatically follows new
 * `activeSessionId` turns unless the user explicitly pinned an older turn.
 */
export function resolveSelectedMemberSessionId(
  sessions: readonly { session_id: string }[],
  activeSessionId: string | null,
  currentSessionId: string | null,
  pinnedByUser: boolean,
): string | null {
  if (sessions.length === 0) {
    return activeSessionId ?? null;
  }
  if (
    pinnedByUser &&
    currentSessionId &&
    sessions.some((row) => row.session_id === currentSessionId)
  ) {
    return currentSessionId;
  }
  if (activeSessionId && sessions.some((row) => row.session_id === activeSessionId)) {
    return activeSessionId;
  }
  return sessions[0].session_id;
}

/**
 * Owner interjections / direct messages targeting this member on the Swarm board,
 * annotated with whether the member's `delivered_seq` has already reached them.
 */
export function filterMemberInterjections(
  boardMessages: readonly SwarmBoardMessage[],
  memberName: string,
  deliveredSeq: number,
): MemberInterjectionItem[] {
  return boardMessages
    .filter(
      (msg) =>
        msg.sender_name === null &&
        msg.kind === 'directive' &&
        msg.mentions.includes(memberName),
    )
    .sort((a, b) => a.seq - b.seq)
    .map((message) => ({
      message,
      delivered: message.seq <= deliveredSeq,
    }));
}

/**
 * Formal board messages posted by this member (e.g. `swarm_post` results/handoffs),
 * so deliverables sent via the board are visible alongside the raw assistant reply.
 */
export function filterMemberBoardReplies(
  boardMessages: readonly SwarmBoardMessage[],
  memberName: string,
): SwarmBoardMessage[] {
  return boardMessages
    .filter((msg) => msg.sender_name === memberName && msg.kind !== 'ack')
    .sort((a, b) => a.seq - b.seq);
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

function lastNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * Extracts a concise single-line live status banner (current thought or active tool)
 * for the top of the member's execution timeline while a turn is running.
 */
export function summarizeMemberLiveActivity(
  steps: readonly Step[],
  live: boolean,
): MemberLiveActivity | null {
  if (!live || steps.length === 0) return null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.kind !== 'thinking' && step.status === 'running') {
      const label = [step.verb, step.target].filter(Boolean).join(' ').trim() || step.toolName || 'Running';
      return {
        kind: 'tool',
        label,
        detail: step.detail ? firstNonEmptyLine(step.detail) : undefined,
      };
    }
  }
  const tail = steps[steps.length - 1];
  if (tail?.kind === 'thinking') {
    const snippet = tail.detail ? lastNonEmptyLine(tail.detail) : '';
    return {
      kind: 'thinking',
      label: snippet || tail.target || '',
    };
  }
  return null;
}
