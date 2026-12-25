import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { t as tr, useLocale as useChatLocale } from './lib-i18n.ts';
import { stripStrayCharsWithOffset } from './lib-composer-keys.ts';
import { providerLabel } from './lib-labels.ts';
import type { Profile } from './lib-types.ts';
import { AgentFace } from './ui-pixel-mascot.tsx';

/**
 * Typing "@" anywhere in the composer summons a collaborator at the caret: the text before
 * the "@" stays with the current segment and the text after it moves to the new agent.
 */

export interface CallMentionCandidate {
  profile: Profile;
  /** Already has a segment in the composer. */
  used: boolean;
  /** Has an earlier context in this conversation that it can continue. */
  reusable: boolean;
}

export interface CallMentionOrigin {
  /** Seat key of the segment the "@" was typed in, or null for the main line. */
  segment: string | null;
  before: string;
  after: string;
  /** The typed "@query" as [start, end) offsets in the field's text. */
  range: { start: number; end: number };
}

export interface CallMentionSource {
  candidates: () => CallMentionCandidate[];
  choose: (profile: Profile, origin: CallMentionOrigin) => void;
  /** Menu heading; defaults to the call-a-collaborator hint. */
  title?: string;
  /** Secondary line for an item, replacing the default reuse hint. */
  describe?: (item: CallMentionCandidate) => string | undefined;
}

/** One promoted Call capsule folded back into the main composer as an inline `@Agent` mention. */
export interface PromotedInlineMention {
  profileId: string;
  provider: string;
  name: string;
  model?: string | null;
  modelProvider?: string | null;
  effort?: string | null;
  text: string;
}

/** The main line, as seen by the collaborator segments below it. */
export interface CallMainSegmentApi {
  getText: () => string;
  setText: (value: string) => void;
  /** Focus the main line with the caret at `caret`, or at its end. */
  focus: (caret?: number) => void;
  /** Attachment draft key of the main line, so a merged segment can hand its files over. */
  attachmentDraftKey: string | null;
  /** Appends structured inline `@Agent` pills + trailing text into the main line (used when promoting Call capsules into `/swarm` or active Swarm mode). */
  appendInlineMentions?: (entries: readonly PromotedInlineMention[]) => void;
}

// After a Latin word character the "@" is part of an address (name@example.com), not a summons.
const ADDRESS_CHARACTER = /[A-Za-z0-9._%+-]/;
const isAt = (character: string | undefined) => character === '@' || character === '＠';

/** Index of an "@" that was just typed as a summons, or null. */
export function mentionTriggerAt(previous: string, next: string, caret: number, inserted?: string | null): number | null {
  const at = caret - 1;
  if (!isAt(next[at]) || previous === next) return null;
  // A selection replacement need not increase length. Require explicit single-character
  // input in that case: deleting text after an existing @ must not open the menu.
  if (inserted && inserted !== next[at]) return null;
  if (next.length > previous.length + 1 || (!inserted && next.length !== previous.length + 1)) return null;
  if (!previous.startsWith(next.slice(0, at)) || !previous.endsWith(next.slice(caret))) return null;
  if (at > 0 && ADDRESS_CHARACTER.test(next[at - 1])) return null;
  return at;
}

type MentionState = {
  at: number;
  query: string;
  index: number;
  anchor: HTMLElement;
  readValue: () => string;
  readCaret: () => number;
};

export function useCallMention(source: CallMentionSource | undefined, segment: string | null) {
  const [state, setState] = useState<MentionState | null>(null);
  const matching = (query: string) =>
    (source?.candidates() ?? []).filter((item) => !query || item.profile.name.toLowerCase().includes(query));
  const items = state ? matching(state.query) : [];
  // An "@" that names nobody is ordinary text: the menu steps aside and takes no keys, but stays
  // ready, so deleting a typo brings it back.
  const visible = !!state && (items.length > 0 || !state.query);
  const firstFree = items.findIndex((item) => !item.used);
  const index = items[state?.index ?? 0]?.used ? Math.max(0, firstFree) : (state?.index ?? 0);

  const close = () => setState(null);
  // Moving the caret is not an edit, so it is followed separately. The menu goes once the caret
  // leaves the "@query"; moving the caret never brings a hidden menu back.
  const followCaret = useRef<() => void>(() => {});
  followCaret.current = () => {
    if (!state) return;
    const caret = state.readCaret();
    const value = state.readValue();
    const query = value.slice(state.at + 1, caret).toLowerCase();
    if (caret > state.at && isAt(value[state.at]) && query === state.query) return;
    if (!visible || caret <= state.at || !isAt(value[state.at]) || /\s/.test(query) || !matching(query).length) setState(null);
    else setState({ ...state, query, index: 0 });
  };
  const active = !!state;
  useEffect(() => {
    if (!active) return;
    // Text an IME is still composing is not part of the query until it is committed.
    let composing = false;
    const start = () => { composing = true; };
    const end = () => { composing = false; };
    const move = () => { if (!composing) followCaret.current(); };
    document.addEventListener('compositionstart', start, true);
    document.addEventListener('compositionend', end, true);
    document.addEventListener('selectionchange', move);
    return () => {
      document.removeEventListener('compositionstart', start, true);
      document.removeEventListener('compositionend', end, true);
      document.removeEventListener('selectionchange', move);
    };
  }, [active]);
  const choose = (item: CallMentionCandidate | undefined) => {
    if (!state || !source || !item || item.used) return;
    const value = state.readValue();
    const caret = Math.max(state.readCaret(), state.at + 1);
    const before = value.slice(0, state.at).replace(/[ \t]+$/, '');
    const after = value.slice(caret).replace(/^[ \t]+/, '');
    setState(null);
    source.choose(item.profile, { segment, before, after, range: { start: state.at, end: caret } });
  };
  /** Call after an editable field's text changed; `previous` is the text before this edit. */
  const handleTextChange = (
    anchor: HTMLElement,
    previous: string,
    next: string,
    caret: number,
    readValue: () => string = () => next,
    readCaret: () => number = () => caret,
    inserted?: string | null,
  ) => {
    if (!source || previous === next) return;
    const at = mentionTriggerAt(previous, next, caret, inserted);
    if (state && at === null) {
      const query = next.slice(state.at + 1, caret);
      if (caret <= state.at || !isAt(next[state.at]) || /\s/.test(query)) setState(null);
      else setState({ ...state, query: query.toLowerCase(), index: 0, anchor, readValue, readCaret });
      return;
    }
    if (at !== null) setState({ at, query: '', index: 0, anchor, readValue, readCaret });
  };
  /** Call after the textarea's value changed; `previous` is the value before this edit. */
  const handleChange = (element: HTMLTextAreaElement, previous: string, inserted?: string | null) => {
    if (!source) return;
    // compositionend can arrive before onChange normalizes the DOM selection.
    const read = () => stripStrayCharsWithOffset(element.value, element.selectionStart);
    const { text, offset } = read();
    handleTextChange(element, previous, text, offset, () => read().text, () => read().offset, inserted);
  };
  /** Returns true when the open menu handled the key. */
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!state || !visible || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      let next = index;
      for (let k = 0; k < items.length; k++) {
        next = (next + step + items.length) % items.length;
        if (!items[next].used) break;
      }
      setState({ ...state, index: next });
      return true;
    }
    if (items.length && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault();
      choose(items[index]);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setState(null);
      return true;
    }
    return false;
  };
  const menu = state && visible
    ? createPortal(
        <MentionMenu
          anchor={state.anchor}
          items={items}
          index={index}
          title={source?.title}
          describe={source?.describe}
          onChoose={choose}
        />,
        document.body,
      )
    : null;
  return { open: visible, handleChange, handleTextChange, handleKeyDown, close, menu };
}

function MentionMenu({
  anchor,
  items,
  index,
  title,
  describe,
  onChoose,
}: {
  anchor: HTMLElement;
  items: CallMentionCandidate[];
  index: number;
  title?: string;
  describe?: (item: CallMentionCandidate) => string | undefined;
  onChoose: (item: CallMentionCandidate) => void;
}) {
  useChatLocale();
  const node = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const height = node.current?.offsetHeight ?? 0;
      const width = node.current?.offsetWidth ?? 260;
      const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
      // The composer sits at the bottom of the page, so the menu opens upward when it fits.
      setPosition(box.top >= height + 14
        ? { left, bottom: window.innerHeight - box.top + 6 }
        : { left, top: Math.min(window.innerHeight - height - 8, box.bottom + 6) });
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [anchor, items.length]);
  return (
    <div
      ref={node}
      className="call-mention-menu"
      role="listbox"
      aria-label={tr('召唤协作者', 'Call a collaborator')}
      style={{ ...position, visibility: position ? 'visible' : 'hidden' }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="call-mention-title">{title ?? tr('召唤协作者 · 光标后的文字归它', 'Call a collaborator · text after the caret goes to it')}</div>
      {items.length ? (
        items.map((item, i) => (
          <button
            key={item.profile.id}
            type="button"
            role="option"
            className="call-mention-item"
            aria-selected={i === index}
            disabled={item.used}
            onClick={() => onChoose(item)}
          >
            <AgentFace profile={item.profile} size={32} />
            <span className="call-mention-text">
              <span>{item.profile.name}</span>
              <small>
                {providerLabel[item.profile.provider] ?? item.profile.provider}
                {describe
                  ? (() => {
                      const extra = describe(item);
                      return extra ? ' · ' + extra : '';
                    })()
                  : item.used
                    ? tr(' · 已在输入框中', ' · Already added')
                    : item.reusable
                      ? tr(' · 可续接上下文', ' · Can resume context')
                      : ''}
              </small>
            </span>
          </button>
        ))
      ) : (
        <div className="call-mention-empty">{tr('没有匹配的协作者', 'No matching collaborators')}</div>
      )}
    </div>
  );
}
