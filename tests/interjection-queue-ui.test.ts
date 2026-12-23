import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';
import {
  alternateDeliveryMode,
  createComposerKeys,
  hasStrayArrowControlChars,
  isStrayArrowControlInsert,

  stripStrayArrowControlChars,
  stripStrayCharsWithOffset,
  stripStrayCharsWithSelection,
} from '../packages/workbench/src/lib-composer-keys.ts';
import { getLocale, setLocale } from '../packages/workbench/src/lib-i18n.ts';

/** Deterministic clock so IME post-composition settle windows are exact. */
function manualClock(start = 0) {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    },
  };
}

const readSource = (relative: string) => fs.readFileSync(path.resolve(relative), 'utf8');

const composerSource = readSource('packages/workbench/src/ui-conversation.tsx');
const queueSource = readSource('packages/workbench/src/ui-conversation-interjections.tsx');
const queueStyles = readSource('packages/workbench/src/styles-conversation-interjections.css');
const detailSource = readSource('packages/workbench/src/sessions/ConversationDetail.tsx');
const appSource = readSource('packages/workbench/src/app.tsx');
const quoteComposerSource = readSource('packages/workbench/src/ui-quote-composer.tsx');
const agentCallSource = readSource('packages/workbench/src/ui-agent-call.tsx');

/** Load `ui-conversation-interjections.tsx` in Node by stubbing CSS/media and sharing live React + i18n. */
let cachedInterjectionsMod: Promise<any> | null = null;
function loadInterjectionsModule() {
  if (cachedInterjectionsMod) return cachedInterjectionsMod;
  cachedInterjectionsMod = (async () => {
    const reactUrl = import.meta.resolve('react');
    const reactDomUrl = import.meta.resolve('react-dom');
    const jsxRuntimeUrl = import.meta.resolve('react/jsx-runtime');
    const i18nUrl = pathToFileURL(path.resolve('packages/workbench/src/lib-i18n.ts')).href;
    const result = await build({
      entryPoints: [path.resolve('packages/workbench/src/ui-conversation-interjections.tsx')],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      plugins: [
        {
          name: 'test-stubs',
          setup(b) {
            b.onResolve({ filter: /^react$/ }, () => ({ path: reactUrl, external: true }));
            b.onResolve({ filter: /^react-dom$/ }, () => ({ path: reactDomUrl, external: true }));
            b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: jsxRuntimeUrl, external: true }));
            b.onResolve({ filter: /lib-i18n\.ts$/ }, () => ({ path: i18nUrl, external: true }));
            b.onResolve({ filter: /\.(css|mp4|jpg|jpeg|webp|png|svg)$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-asset',
            }));
            b.onLoad({ filter: /.*/, namespace: 'stub-asset' }, () => ({
              contents: 'export default "";',
              loader: 'js',
            }));
            b.onResolve({ filter: /ui-avatar\.tsx$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-avatar',
            }));
            b.onLoad({ filter: /.*/, namespace: 'stub-avatar' }, () => ({
              contents: 'export function Pebble() { return null; }',
              loader: 'js',
            }));
            b.onResolve({ filter: /ui-conversation\.tsx$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-chat-message',
            }));
            b.onLoad({ filter: /.*/, namespace: 'stub-chat-message' }, () => ({
              contents: `import { jsx } from 'react/jsx-runtime';
export function ChatMessage({ text, attachments }) {
  return jsx('div', { 'data-mock-chat-message': '1', children: [text, attachments] });
}`,
              loader: 'js',
            }));
            b.onResolve({ filter: /ui-chat-attachments\.tsx$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-attachments',
            }));
            b.onLoad({ filter: /.*/, namespace: 'stub-attachments' }, () => ({
              contents: `import { jsx } from 'react/jsx-runtime';
export function MessageAttachments({ attachments }) {
  return jsx('div', { 'data-mock-attachments': String(attachments?.length ?? 0) });
}`,
              loader: 'js',
            }));
          },
        },
      ],
    });
    const code = result.outputFiles[0].text;
    const dataUrl = 'data:text/javascript;base64,' + Buffer.from(code, 'utf8').toString('base64');
    return import(dataUrl);
  })();
  return cachedInterjectionsMod;
}

const makeInterjection = (overrides: Record<string, unknown> = {}) => ({
  id: 'ij-1',
  sequence: 1,
  conversation_id: 'conv-1',
  branch_id: 'branch-1',
  target_session_id: 'sess-1',
  delivered_session_id: null,
  status: 'queued',
  delivery: 'next_turn',
  text: 'Please also check the tests',
  attachments: [],
  created_at: '2026-12-10T10:00:00.000Z',
  updated_at: '2026-12-10T10:00:00.000Z',
  native_message_id: null,
  error: null,
  ...overrides,
});

test('composer keys: Enter sends once and repeat is ignored', () => {
  const keys = createComposerKeys(manualClock().now);
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
  assert.equal(keys.keyDown({ key: 'Enter', repeat: true }), 'ignore');
  assert.equal(keys.keyDown({ key: 'a' }), 'native');
  assert.equal(keys.keyDown({ key: 'Escape' }), 'native');
});

test('composer keys: Shift+Enter stays native even with altEnter and arrowUp enabled', () => {
  const keys = createComposerKeys(manualClock().now, { altEnter: true, arrowUp: true });
  assert.equal(keys.keyDown({ key: 'Enter', shiftKey: true }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', shiftKey: true, altKey: true }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', shiftKey: true, repeat: true }), 'native');
});

test('composer keys: Alt+Enter triggers alt-send only when opted in and ignores repeat', () => {
  const off = createComposerKeys(manualClock().now);
  assert.equal(off.keyDown({ key: 'Enter', altKey: true }), 'native');

  const on = createComposerKeys(manualClock().now, { altEnter: true });
  assert.equal(on.keyDown({ key: 'Enter', altKey: true }), 'alt-send');
  assert.equal(on.keyDown({ key: 'Enter', altKey: true, repeat: true }), 'ignore');
});

test('composer keys: Ctrl+Enter and Escape act on the queue only when opted in', () => {
  const off = createComposerKeys(manualClock().now);
  assert.equal(off.keyDown({ key: 'Enter', ctrlKey: true }), 'send');
  assert.equal(off.keyDown({ key: 'Escape' }), 'native');

  const time = manualClock();
  const on = createComposerKeys(time.now, { ctrlEnter: true, escape: true });
  assert.equal(on.keyDown({ key: 'Enter' }), 'send');
  assert.equal(on.keyDown({ key: 'Enter', ctrlKey: true }), 'send-all');
  assert.equal(on.keyDown({ key: 'Enter', metaKey: true }), 'send-all');
  assert.equal(on.keyDown({ key: 'Enter', ctrlKey: true, repeat: true }), 'ignore');
  assert.equal(on.keyDown({ key: 'Escape' }), 'interrupt');
  assert.equal(on.keyDown({ key: 'Escape', repeat: true }), 'ignore');
  assert.equal(on.keyDown({ key: 'Escape', shiftKey: true }), 'native');
  on.compositionStart();
  assert.equal(on.keyDown({ key: 'Escape' }), 'native');
  on.compositionEnd();
  assert.equal(on.keyDown({ key: 'Escape' }), 'ignore');
  time.advance(80);
  assert.equal(on.keyDown({ key: 'Escape' }), 'interrupt');
});

test('composer keys: unmodified ArrowUp triggers take-back only when opted in', () => {
  const off = createComposerKeys(manualClock().now, { altEnter: true });
  assert.equal(off.keyDown({ key: 'ArrowUp' }), 'native');

  const on = createComposerKeys(manualClock().now, { arrowUp: true });
  assert.equal(on.keyDown({ key: 'ArrowUp' }), 'take-back');
  assert.equal(on.keyDown({ key: 'ArrowUp', shiftKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', altKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', ctrlKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', metaKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', repeat: true }), 'native');
});

test('composer keys: IME composition guards Enter, Alt+Enter, and ArrowUp', () => {
  const time = manualClock();
  const keys = createComposerKeys(time.now, { altEnter: true, arrowUp: true });

  keys.compositionStart();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', altKey: true }), 'native');
  assert.equal(keys.keyDown({ key: 'ArrowUp' }), 'native');
  keys.compositionEnd();

  // Post-composition settle window blocks accidental confirm Enter / Alt+Enter.
  assert.equal(keys.keyDown({ key: 'Enter' }), 'ignore');
  assert.equal(keys.keyDown({ key: 'Enter', altKey: true }), 'ignore');
  assert.equal(keys.keyDown({ key: 'Enter', isComposing: true }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', keyCode: 229 }), 'native');
  assert.equal(keys.keyDown({ key: 'ArrowUp', isComposing: true }), 'native');
  assert.equal(keys.keyDown({ key: 'ArrowUp', keyCode: 229 }), 'native');

  // KeyUp clears the settle guard immediately so the next Enter sends.
  keys.keyUp({ key: 'Enter' });
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
  assert.equal(keys.keyDown({ key: 'Enter', altKey: true }), 'alt-send');

  // After a fresh compositionEnd, waiting 80ms also releases the guard.
  keys.compositionStart();
  keys.compositionEnd();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'ignore');
  time.advance(80);
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');

  // Reset drops a stuck composition cleanly.
  keys.compositionStart();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'native');
  keys.reset();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
});

test('composer key helpers alternate delivery modes', () => {
  assert.equal(alternateDeliveryMode('queue'), 'steer');
  assert.equal(alternateDeliveryMode('auto'), 'steer');
  assert.equal(alternateDeliveryMode('steer'), 'queue');
});

test('interjection helpers distinguish edit-paused (EDITING) labels in Chinese and English', async () => {
  const mod = await loadInterjectionsModule();
  const prevLocale = getLocale();
  try {
    const editingItem = makeInterjection({
      status: 'paused',
      error: { code: 'EDITING', message: 'Editing queued input.' },
    });
    const pausedItem = makeInterjection({
      status: 'paused',
      error: { code: 'COORDINATOR_RESTARTED', message: 'Queued input is paused after restart.' },
    });
    const queuedItem = makeInterjection({ status: 'queued' });
    const deliveredCurrent = makeInterjection({ status: 'accepted', delivery: 'current_turn' });
    const onBoard = makeInterjection({ status: 'accepted', delivery: 'next_turn', delivered_session_id: null });
    const deliveredNext = { ...onBoard, delivered_session_id: 'session-next' };

    assert.equal(mod.isEditPausedInterjection(editingItem), true);
    assert.equal(mod.isEditPausedInterjection(pausedItem), false);
    assert.equal(mod.isEditPausedInterjection(queuedItem), false);

    assert.equal(mod.interjectionErrorText(editingItem), '');
    assert.equal(mod.interjectionErrorText(pausedItem), 'Queued input is paused after restart.');

    setLocale('zh-CN');
    assert.equal(mod.interjectionLabel(editingItem), '正在编辑');
    assert.equal(mod.interjectionLabel(pausedItem), '已暂停');
    assert.equal(mod.interjectionLabel(queuedItem), '等待当前回复结束');
    assert.equal(mod.interjectionLabel(deliveredCurrent), '已送入当前回合');
    assert.equal(mod.interjectionLabel(onBoard), '已排队，等待主控');
    assert.equal(mod.interjectionLabel(deliveredNext), '已开始下一回合');

    setLocale('en');
    assert.equal(mod.interjectionLabel(editingItem), 'Editing');
    assert.equal(mod.interjectionLabel(pausedItem), 'Paused');
    assert.equal(mod.interjectionLabel(queuedItem), 'Waiting for current reply');
    assert.equal(mod.interjectionLabel(deliveredCurrent), 'Delivered to current turn');
    assert.equal(mod.interjectionLabel(onBoard), 'Queued for coordinator');
    assert.equal(mod.interjectionLabel(deliveredNext), 'Next turn started');

    assert.equal(mod.isInterjectionEditable(queuedItem), true);
    assert.equal(mod.isInterjectionEditable(pausedItem), true);
    assert.equal(mod.isInterjectionEditable(makeInterjection({ status: 'dispatching' })), false);
    assert.equal(mod.isInterjectionEditable(deliveredCurrent), false);

    assert.equal(mod.isTakenBackInterjection(makeInterjection({ status: 'cancelled', error: { code: 'TAKEN_BACK', message: '' } })), true);
    assert.equal(mod.isTakenBackInterjection(makeInterjection({ status: 'cancelled' })), false);
  } finally {
    setLocale(prevLocale);
  }
});

test('InterjectionQueue renders send-now, pause/resume, edit, cancel, unknown check, and editing state', async () => {
  const mod = await loadInterjectionsModule();
  const prevLocale = getLocale();
  try {
    setLocale('en');
    const html = renderToStaticMarkup(
      createElement(mod.ConversationInterjections, {
        compact: true,
        projectId: 'proj-1',
        items: [
          makeInterjection({ id: 'ij-q', status: 'queued', text: 'Queued item' }),
          makeInterjection({
            id: 'ij-edit',
            status: 'paused',
            text: 'Being edited',
            error: { code: 'EDITING', message: 'Editing queued input.' },
          }),
          makeInterjection({
            id: 'ij-u',
            status: 'unknown',
            text: 'Unconfirmed item',
          }),
          makeInterjection({
            id: 'ij-acc',
            status: 'accepted',
            delivery: 'next_turn',
            delivered_session_id: 'sess-9',
            text: 'Delivered next turn',
          }),
        ],
        onCancel: () => {},
        onResume: () => {},
        onReload: () => {},
        onPause: async () => 'ok',
        onEdit: async () => 'ok',
        onSendNow: () => {},
      }),
    );

    assert.ok(html.includes('interjection-queue'));
    assert.ok(html.includes('data-status="queued"'));
    assert.ok(html.includes('data-editing="1"'));
    assert.ok(html.includes('Editing'));
    assert.ok(!html.includes('Editing queued input.'));
    assert.ok(html.includes('interjection-queue-icon-steer'));
    assert.ok(html.includes('Pause this queued message'));
    assert.ok(html.includes('Edit this queued message'));
    assert.ok(html.includes('Cancel this queued message'));
    assert.ok(html.includes('Continue sending'));
    assert.ok(html.includes('Check status'));
    assert.ok(html.includes('Execution records'));
  } finally {
    setLocale(prevLocale);
  }
});

test('ChatComposer and ConversationDetail wire deliveryMode, the queue keys, and preserve Swarm/backend safeguards', () => {
  // ChatComposer opt-in keys, optional deliveryMode, and split circular send + steer actions
  assert.ok(composerSource.includes(`createComposerKeys(undefined, { altEnter: true, ctrlEnter: true, arrowUp: true, escape: true })`));
  assert.ok(composerSource.includes(`deliveryMode?: DeliveryMode`));
  assert.ok(composerSource.includes(`activeSendBehavior?: DeliveryMode`));

  assert.match(composerSource, /action === ['"]native['"] \|\| \(action === ['"]alt-send['"] && !alternateMode\)/);
  assert.ok(composerSource.includes(`className="chat-send-split"`));
  assert.ok(composerSource.includes(`icon={activeSendBehavior === 'steer' ? 'send' : 'bolt'}`));
  assert.ok(composerSource.includes(`void submit(primaryMode)`));
  assert.ok(composerSource.includes(`void submit(alternateMode)`));

  // InterjectionQueue source exports and editor UI
  assert.ok(queueSource.includes(`export type QueuedActionOutcome`));
  assert.ok(queueSource.includes(`export type QueuedEditInput`));
  assert.ok(queueSource.includes(`QueuedEditor`));
  assert.ok(queueSource.includes(`interjection-queue-editor`));

  // ConversationDetail wires pause, edit, resume, send_now (interrupt_if_unsteerable: true),
  // plain steer with interrupt_if_unsteerable: false, and keeps Swarm delivery logic intact.
  assert.ok(detailSource.includes(`'conversations.interjection.pause'`));
  assert.ok(detailSource.includes(`'conversations.interjection.edit'`));
  assert.ok(detailSource.includes(`'conversations.interjection.resume'`));
  assert.ok(detailSource.includes(`'conversations.interjection.send_now'`));
  assert.ok(detailSource.includes(`interrupt_if_unsteerable: true`));
  assert.ok(detailSource.includes(`interrupt_if_unsteerable: false`));
  assert.ok(detailSource.includes(`activeSendBehavior="auto"`));
  assert.ok(detailSource.includes(`'conversations.interjection.flush'`));
  assert.ok(detailSource.includes(`'conversations.interjection.take_back'`));
  assert.ok(detailSource.includes(`onInterrupt={!editing && active ? interruptReply : undefined}`));
  assert.ok(detailSource.includes(`onStop={stopCurrentTurn}`));
  assert.ok(detailSource.includes(`PendingSwarmSend`));
  assert.ok(detailSource.includes(`classifySwarmSnapshotDelivery`));

  // CSS guards animations behind prefers-reduced-motion and shows quick buttons on touch/narrow screens.
  assert.ok(queueStyles.includes(`prefers-reduced-motion: no-preference`));
  assert.ok(queueStyles.includes(`prefers-reduced-motion: reduce`));
  assert.ok(queueStyles.includes(`@media (hover: none), (max-width: 720px)`));
  assert.ok(queueStyles.includes(`.chat-send-split`));
});

test('stray macOS arrow control guard intercepts and strips all 8 code points without harming normal input', () => {
  const strayCodePoints = [
    '\u001c',
    '\u001d',
    '\u001e',
    '\u001f',
    '\uf700',
    '\uf701',
    '\uf702',
    '\uf703',
  ];

  for (const ch of strayCodePoints) {
    assert.equal(
      isStrayArrowControlInsert('insertText', ch),
      true,
      `expected insertText for U+${ch.charCodeAt(0).toString(16).toUpperCase()} to be blocked`,
    );
    assert.equal(hasStrayArrowControlChars(ch), true);
    assert.equal(hasStrayArrowControlChars(`abc${ch}def`), true);
    assert.equal(stripStrayArrowControlChars(ch), '');
    assert.equal(stripStrayArrowControlChars(`abc${ch}def`), 'abcdef');
  }

  const allCombined = strayCodePoints.join('');
  assert.equal(isStrayArrowControlInsert('insertText', allCombined), true);
  assert.equal(stripStrayArrowControlChars(`前${allCombined}后`), '前后');

  // Must NEVER intercept IME composition, paste, or non-insertText input types.
  for (const inputType of [
    'insertCompositionText',
    'insertFromPaste',
    'insertFromDrop',
    'deleteContentBackward',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isStrayArrowControlInsert(inputType, '\u001d'), false);
    assert.equal(isStrayArrowControlInsert(inputType, '\uf703'), false);
  }

  // Must NEVER intercept empty/nullish data, mixed normal text, or standard whitespace/Unicode.
  for (const normal of [
    '',
    ' ',
    '\n',
    '\r\n',
    '\t',
    'a',
    'Hello, world!',
    '你好，世界',
    '🚀😀👩‍💻',
    'a\u001d',
    '\u00a0',
  ]) {
    assert.equal(isStrayArrowControlInsert('insertText', normal), false);
  }
  assert.equal(isStrayArrowControlInsert('insertText', null), false);
  assert.equal(isStrayArrowControlInsert('insertText', undefined), false);

  // Normal text, Chinese, emoji, newlines, and tabs remain untouched when stripping.
  const untouched = 'Hello 世界 🚀\n\tsecond line\u00a0end';
  assert.equal(hasStrayArrowControlChars(untouched), false);
  assert.equal(stripStrayArrowControlChars(untouched), untouched);
});

test('stray arrow control stripping preserves caret and selection offsets instead of resetting to 0', () => {
  // Trailing U+001D at end of input (Issue #25 primary repro): caret stays at end (5), not 0.
  assert.deepEqual(stripStrayCharsWithOffset('hello\u001d', 6), {
    text: 'hello',
    offset: 5,
  });

  // Leading stray char before caret collapses offset by 1.
  assert.deepEqual(stripStrayCharsWithOffset('\u001chello', 1), {
    text: 'hello',
    offset: 0,
  });

  // Caret inside multi-byte CJK / emoji text with stray chars before and after caret.
  assert.deepEqual(stripStrayCharsWithOffset('你好\u001d世界\uf703', 4), {
    text: '你好世界',
    offset: 3,
  });
  assert.deepEqual(stripStrayCharsWithOffset('你好\u001d世界\uf703', 2), {
    text: '你好世界',
    offset: 2,
  });
  assert.deepEqual(stripStrayCharsWithOffset('hi 😀\u001d!', 6), {
    text: 'hi 😀!',
    offset: 5,
  });

  // Out-of-bounds offsets are clamped safely.
  assert.deepEqual(stripStrayCharsWithOffset('ab\u001d', -3), { text: 'ab', offset: 0 });
  assert.deepEqual(stripStrayCharsWithOffset('ab\u001d', 99), { text: 'ab', offset: 2 });

  // Non-collapsed selection range spanning stray characters remaps both start and end.
  assert.deepEqual(stripStrayCharsWithSelection('a\u001dbc\uf703d', 1, 5), {
    text: 'abcd',
    start: 1,
    end: 3,
    changed: true,
  });
  assert.deepEqual(stripStrayCharsWithSelection('clean text', 3, 7), {
    text: 'clean text',
    start: 3,
    end: 7,
    changed: false,
  });
});

test('workbench wires capture-phase beforeinput guard, rich composer DOM/boundary guards, and textarea sanitization', () => {
  // Layer 1: app.tsx global capture-phase beforeinput listener with cleanup.
  assert.ok(appSource.includes(`isStrayArrowControlInsert(event.inputType, event.data)`));
  assert.ok(
    appSource.includes(`document.addEventListener('beforeinput', blockStrayArrowControlInsert, { capture: true })`),
  );
  assert.ok(
    appSource.includes(`document.removeEventListener('beforeinput', blockStrayArrowControlInsert, { capture: true })`),
  );

  // Layer 2: ui-quote-composer.tsx strips stray chars in readSegmentsFromDom, reads selection
  // BEFORE mutating Text.nodeValue, restores selection via applyDomSelection, and guards macOS boundaries.
  assert.ok(quoteComposerSource.includes(`stripStrayArrowControlChars(raw)`));
  assert.ok(quoteComposerSource.includes(`cleanStrayArrowCharsInDom(root)`));
  const readBeforeMutateIdx = quoteComposerSource.indexOf(`readDomSelectionRange(root, true)`);
  const mutateNodeValueIdx = quoteComposerSource.indexOf(`node.nodeValue = cleaned`);
  assert.ok(readBeforeMutateIdx > 0 && mutateNodeValueIdx > readBeforeMutateIdx);
  assert.ok(quoteComposerSource.includes(`applyDomSelection(root, preservedSelection.anchor, preservedSelection.focus)`));

  // Boundary arrow key interception runs after onKeyDown parent callback and quote traversal.
  const parentCallbackIdx = quoteComposerSource.indexOf(`if (handledByParent || event.defaultPrevented || composing) return;`);
  const boundaryGuardIdx = quoteComposerSource.indexOf(`(event.key === 'ArrowRight' && live.focus >= docLen)`);
  assert.ok(parentCallbackIdx > 0 && boundaryGuardIdx > parentCallbackIdx);
  assert.ok(quoteComposerSource.includes(`(event.key === 'ArrowLeft' && live.focus <= 0)`));
  assert.ok(quoteComposerSource.includes(`(event.key === 'ArrowDown' && live.focus >= docLen)`));
  assert.ok(quoteComposerSource.includes(`(event.key === 'ArrowUp' && live.focus <= 0)`));

  // Layer 3: fallback sanitization on plain <textarea> composers in ui-conversation.tsx and ui-agent-call.tsx.
  assert.ok(composerSource.includes(`hasStrayArrowControlChars(raw)`));
  assert.ok(composerSource.includes(`stripStrayCharsWithSelection(raw, start, end)`));
  assert.ok(agentCallSource.includes(`hasStrayArrowControlChars(raw)`));
  assert.ok(agentCallSource.includes(`stripStrayCharsWithSelection(`));
});
