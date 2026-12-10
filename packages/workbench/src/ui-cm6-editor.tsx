import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { markdown } from '@codemirror/lang-markdown';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { python } from '@codemirror/lang-python';

/**
 * CodeMirror 6 source editor. Loaded on demand so no CodeMirror weight ever reaches the
 * first paint; the stage keeps a skeleton on screen until this chunk resolves.
 */

export interface Cm6EditorProps {
  /** Current document text. Only pushed into the editor when `resetKey` changes. */
  value: string;
  /** One of markdown, javascript, typescript, jsx, tsx, json, css, html, python, plain. */
  language: string;
  readOnly?: boolean;
  onChange: (next: string) => void;
  /** Ctrl+S / Cmd+S inside the editor. */
  onSave?: () => void;
  /** Bump when the document is replaced from the outside (open, merge, use AI version). */
  resetKey?: string | number;
}

function languageExtension(language: string) {
  switch (language) {
    case 'markdown':
      return [markdown(), EditorView.lineWrapping];
    case 'javascript':
      return [javascript()];
    case 'typescript':
      return [javascript({ typescript: true })];
    case 'jsx':
      return [javascript({ jsx: true })];
    case 'tsx':
      return [javascript({ typescript: true, jsx: true })];
    case 'json':
      return [json()];
    case 'css':
      return [css()];
    case 'html':
      return [html()];
    case 'python':
      return [python()];
    default:
      return [];
  }
}

/** Every colour is a theme token, so the editor follows light and dark without a second theme. */
const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--plum-ink)' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--moss-ink)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--persimmon-ink)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--ink-3)', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--persimmon-ink)' },
  { tag: [tags.typeName, tags.className], color: 'var(--saffron-ink)' },
  { tag: tags.tagName, color: 'var(--plum-ink)' },
  { tag: tags.attributeName, color: 'var(--saffron-ink)' },
  { tag: tags.heading, color: 'var(--ink)', fontWeight: '600' },
  { tag: tags.link, color: 'var(--persimmon-ink)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
]);

export function Cm6Editor({ value, language, readOnly = false, onChange, onSave, resetKey = '' }: Cm6EditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartment = useRef(new Compartment());
  const readOnlyCompartment = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const valueRef = useRef(value);
  valueRef.current = value;
  const languageRef = useRef(language);
  languageRef.current = language;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const initial = valueRef.current;
    // CodeMirror joins lines with "\n" by default, which would silently turn a whole CRLF file
    // into LF on the first keystroke. Keep CRLF files CRLF (mixed files keep the default).
    const crlfOnly = initial.includes('\r\n') && !/(^|[^\r])\n/.test(initial);
    const state = EditorState.create({
      doc: initial,
      extensions: [
        ...(crlfOnly ? [EditorState.lineSeparator.of('\r\n')] : []),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        search({ top: true }),
        highlightSelectionMatches(),
        syntaxHighlighting(highlightStyle),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        languageCompartment.current.of(languageExtension(languageRef.current)),
        readOnlyCompartment.current.of(EditorState.readOnly.of(readOnlyRef.current)),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          onChangeRef.current(update.state.doc.toString());
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: languageCompartment.current.reconfigure(languageExtension(language)) });
  }, [language]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: readOnlyCompartment.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    const next = valueRef.current;
    if (current === next) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: next } });
  }, [resetKey]);

  return <div className='doc-stage-cm' ref={hostRef} />;
}
