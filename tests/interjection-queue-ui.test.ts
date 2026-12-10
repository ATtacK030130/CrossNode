import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createComposerKeys } from '../packages/workbench/src/lib-composer-keys.ts';
import {
  defaultContextDisplayPref,
  getContextDisplayPref,
  parseContextDisplayPref,
  resetContextDisplayPref,
  setActiveSendBehavior,
} from '../packages/workbench/src/lib-context-display-pref.ts';

/**
 * Wave 2.5 module B: the Claude Code feel for a follow-up sent while a reply is still running.
 * The key map and the preference are pure, so they are exercised directly; the React surfaces are
 * guarded by reading their source, which keeps this file free of JSX, CSS and the DOM.
 */

/** A hand-cranked clock so the IME settle window is deterministic. */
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
const settingsSource = readSource('packages/workbench/src/view-system.tsx');

const prefFrom = (value: unknown) => parseContextDisplayPref(JSON.stringify(value));

test('composer keys: Enter sends once and a held key never sends twice', () => {
  const keys = createComposerKeys(manualClock().now);
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
  assert.equal(keys.keyDown({ key: 'Enter', repeat: true }), 'ignore');
  assert.equal(keys.keyDown({ key: 'a' }), 'native');
  assert.equal(keys.keyDown({ key: 'Escape' }), 'native');
});

test('composer keys: Shift+Enter stays a newline even with both options on', () => {
  const keys = createComposerKeys(manualClock().now, { altEnter: true, arrowUp: true });
  assert.equal(keys.keyDown({ key: 'Enter', shiftKey: true }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', shiftKey: true, altKey: true }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', shiftKey: true, repeat: true }), 'native');
});

test('composer keys: Alt+Enter is the alternate delivery mode only when opted in', () => {
  const off = createComposerKeys(manualClock().now);
  assert.equal(off.keyDown({ key: 'Enter', altKey: true }), 'native');

  const on = createComposerKeys(manualClock().now, { altEnter: true });
  assert.equal(on.keyDown({ key: 'Enter', altKey: true }), 'alt-send');
  assert.equal(on.keyDown({ key: 'Enter', altKey: true, repeat: true }), 'ignore');
});

test('composer keys: only a plain ArrowUp reaches back for the last queued message', () => {
  const off = createComposerKeys(manualClock().now, { altEnter: true });
  assert.equal(off.keyDown({ key: 'ArrowUp' }), 'native');

  const on = createComposerKeys(manualClock().now, { arrowUp: true });
  assert.equal(on.keyDown({ key: 'ArrowUp' }), 'edit-last');
  assert.equal(on.keyDown({ key: 'ArrowUp', shiftKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', altKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', ctrlKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', metaKey: true }), 'native');
  assert.equal(on.keyDown({ key: 'ArrowUp', repeat: true }), 'native');
});

test('composer idle Alt+Enter stays a newline when no alternate follow-up mode is active', () => {
  assert.match(composerSource, /action === ['"]native['"] \|\| \(action === ['"]alt-send['"] && !alternateMode\)/);
});

test('composer keys: an IME candidate Enter never sends or edits', () => {
  const time = manualClock();
  const keys = createComposerKeys(time.now, { altEnter: true, arrowUp: true });

  keys.compositionStart();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', altKey: true }), 'native');
  assert.equal(keys.keyDown({ key: 'ArrowUp' }), 'native');
  keys.compositionEnd();

  // Some engines dispatch compositionend before the Enter that confirmed the candidate.
  assert.equal(keys.keyDown({ key: 'Enter' }), 'ignore');
  assert.equal(keys.keyDown({ key: 'Enter', isComposing: true }), 'native');
  assert.equal(keys.keyDown({ key: 'Enter', keyCode: 229 }), 'native');
  assert.equal(keys.keyDown({ key: 'ArrowUp', keyCode: 229 }), 'native');

  time.advance(80);
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
  // Keyup clears the settle guard, so the next Enter sends at once.
  keys.keyUp({ key: 'Enter' });
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
});

test('composer keys: reset drops a stuck composition', () => {
  const keys = createComposerKeys(manualClock().now, { altEnter: true });
  keys.compositionStart();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'native');
  keys.reset();
  assert.equal(keys.keyDown({ key: 'Enter' }), 'send');
});

test('the active send behavior defaults to auto and rejects foreign values', () => {
  // Enter must never kill a running reply by default: it steers when that is lossless and queues otherwise.
  assert.equal(defaultContextDisplayPref().activeSendBehavior, 'auto');
  assert.equal(parseContextDisplayPref(null).activeSendBehavior, 'auto');
  assert.equal(parseContextDisplayPref('not json').activeSendBehavior, 'auto');
  assert.equal(prefFrom({ activeSendBehavior: 'queue' }).activeSendBehavior, 'queue');
  assert.equal(prefFrom({ activeSendBehavior: 'steer' }).activeSendBehavior, 'steer');
  assert.equal(prefFrom({ activeSendBehavior: 'auto' }).activeSendBehavior, 'auto');
  assert.equal(prefFrom({ activeSendBehavior: 'later' }).activeSendBehavior, 'auto');
  assert.equal(prefFrom({ activeSendBehavior: 42 }).activeSendBehavior, 'auto');
  assert.equal(prefFrom({ activeSendBehavior: null }).activeSendBehavior, 'auto');
});

test('the active send behavior can be flipped and reset', () => {
  try {
    setActiveSendBehavior('queue');
    assert.equal(getContextDisplayPref().activeSendBehavior, 'queue');
    setActiveSendBehavior('steer');
    assert.equal(getContextDisplayPref().activeSendBehavior, 'steer');
  } finally {
    // Other suites read the same store, so leave it on the defaults.
    resetContextDisplayPref();
  }
});

test('the composer opts into Alt+Enter and ArrowUp and renders a split send button', () => {
  assert.ok(composerSource.includes(`createComposerKeys(undefined, { altEnter: true, arrowUp: true })`));
  assert.ok(composerSource.includes(`deliveryMode?: DeliveryMode`));
  assert.ok(composerSource.includes(`activeSendBehavior?: DeliveryMode`));
  assert.ok(composerSource.includes(`onEditLastQueued?: () => void`));
  assert.ok(composerSource.includes(`data-mode={activeSendBehavior}`));
  assert.ok(composerSource.includes(`void submit(primaryMode)`));
  assert.ok(composerSource.includes(`void submit(alternateMode)`));
  // Alt+Enter and the second half of the split button always take the other mode.
  assert.ok(composerSource.includes(`activeSendBehavior === 'steer' ? 'queue' : 'steer'`));
});

test('every queued row can be sent now, edited in place or handed back', () => {
  assert.ok(queueSource.includes(`export type QueuedActionOutcome`));
  assert.ok(queueSource.includes(`onSendNow?: (id: string) => void`));
  assert.ok(queueSource.includes(`onPause?: (id: string) => Promise<QueuedActionOutcome>`));
  assert.ok(queueSource.includes(`onEdit?: (input: QueuedEditInput) => Promise<QueuedActionOutcome>`));
  assert.ok(queueSource.includes(`onReturnToComposer?: (text: string) => void`));
  assert.ok(queueSource.includes(`editRequest?: { id: string; nonce: number } | null`));
  assert.ok(queueSource.includes(`QueuedEditor`));
  assert.ok(queueSource.includes(`interjection-queue-editor`));
});

test('the queue detail wires pause, edit, resume and send-now to the backend', () => {
  assert.ok(detailSource.includes(`'conversations.interjection.send_now'`));
  assert.ok(detailSource.includes(`'conversations.interjection.pause'`));
  assert.ok(detailSource.includes(`'conversations.interjection.edit'`));
  assert.ok(detailSource.includes(`'conversations.interjection.resume'`));
  assert.ok(detailSource.includes(`remove_attachment_ids: input.removeAttachmentIds`));
  assert.ok(detailSource.includes(`resume: input.sendNow ? false : input.resume,`));
  // A message that already left the queue reports BUSY instead of throwing.
  assert.ok(detailSource.includes(`toApiError(error).code === 'BUSY'`));
});

test('a follow-up sent while a reply runs carries the chosen delivery mode', () => {
  assert.ok(
    detailSource.includes(
      `mode: deliveryMode === 'queue' ? 'queue' : deliveryMode === 'steer' ? 'steer' : 'auto',`,
    ),
  );
  assert.ok(detailSource.includes(`interrupt_if_unsteerable: deliveryMode === 'steer',`));
  assert.ok(detailSource.includes(`activeSendBehavior={contextDisplayPref.activeSendBehavior}`));
  assert.ok(detailSource.includes(`onEditLastQueued={editLastQueued}`));
  // The swarm main chat no longer holds attachments back while a reply runs.
  assert.ok(detailSource.includes(`? { priority: 'normal' as const }`));
  // Only an explicit "steer now" may interrupt a running turn; `auto` never kills it.
  assert.ok(detailSource.includes(`? { priority: 'urgent' as const, interrupt_if_unsteerable: true }`));
  // `auto` still steers a running coordinator when it can, without the interrupt fallback.
  assert.ok(detailSource.includes(`: { priority: 'urgent' as const }`));
  // Messaging an open Swarm stays allowed even while the host turn is unconfirmed.
  assert.match(detailSource, /const swarmCommandAllowed =[^;]*swarmHostOpen;/);
});

test('the queue tray keeps its motion behind prefers-reduced-motion', () => {
  assert.ok(queueStyles.includes(`prefers-reduced-motion: no-preference`));
  assert.ok(queueStyles.includes(`prefers-reduced-motion: reduce`));
  assert.ok(queueStyles.includes(`interjection-queue-enter`));
  assert.ok(queueStyles.includes(`interjection-queue-leave`));
  assert.ok(queueStyles.includes(`translateY(8px)`));
  assert.ok(queueStyles.includes(`scale(.96)`));
  assert.ok(queueStyles.includes(`interjection-queue-quick`));
  // Touch and narrow panes cannot hover, so the three buttons stay visible.
  assert.ok(queueStyles.includes(`@media (hover: none), (max-width: 720px)`));
});

test('system settings expose the Enter behaviour and write it back', () => {
  assert.ok(settingsSource.includes(`value={displayPref.activeSendBehavior}`));
  assert.ok(settingsSource.includes(`setActiveSendBehavior(event.target.value as ActiveSendBehavior)`));
});
