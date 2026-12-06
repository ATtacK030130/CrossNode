import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UserQuestion } from '../packages/contracts/src/user-input.ts';
import {
  emptyQuestionDraft, questionAnswers, questionProgress, questionShortcut,
  selectQuestionOption, typeQuestionAnswer,
} from '../packages/workbench/src/lib-user-questions.ts';

const choice: UserQuestion = {
  id: 'approach', question: 'Choose an approach', options: [{label: 'A'}, {label: 'B'}],
  multi_select: false, allow_custom: true, secret: false,
};
const cardKey = {editing: false, button: false};

test('typing a custom answer replaces a single selection without requiring a separate Other click', () => {
  const selected = selectQuestionOption(choice, emptyQuestionDraft(), 'A');
  const typed = typeQuestionAnswer(choice, selected, 'My own approach\nKeep the original behavior.');
  assert.deepEqual(questionAnswers([choice], {approach: typed}), [
    {id: 'approach', selected: [], custom: 'My own approach\nKeep the original behavior.'},
  ]);
  const cleared = typeQuestionAnswer(choice, typed, '');
  assert.equal(questionProgress([choice], {approach: cleared}).firstUnanswered, 0);
  const switchedBack = selectQuestionOption(choice, typed, 'B');
  assert.deepEqual(questionAnswers([choice], {approach: switchedBack}), [{id: 'approach', selected: ['B']}]);
  assert.equal(switchedBack.custom, typed.custom, 'Changing an option must retain the editable custom draft');
});

test('typing a multi-select addition retains selected choices and progress follows answer identities', () => {
  const multi = {...choice, id: 'coverage', multi_select: true};
  const textOnly = {...choice, id: 'notes', options: undefined};
  const selected = selectQuestionOption(multi, emptyQuestionDraft(), 'B');
  const extra = typeQuestionAnswer(multi, selected, 'Also check narrow windows');
  const drafts = {coverage: extra, notes: typeQuestionAnswer(textOnly, emptyQuestionDraft(), 'No regressions')};
  assert.deepEqual(questionAnswers([multi], drafts), [{id: 'coverage', selected: ['B'], custom: 'Also check narrow windows'}]);
  assert.deepEqual(questionProgress([choice, multi, textOnly], drafts), {completed: [false, true, true], answered: 2, firstUnanswered: 0});
  const completed = {...drafts, approach: selectQuestionOption(choice, emptyQuestionDraft(), 'A')};
  assert.deepEqual(questionProgress([textOnly, choice, multi], completed), {completed: [true, true, true], answered: 3, firstUnanswered: -1});
});

test('card keyboard shortcuts leave ordinary typing and IME confirmation untouched', () => {
  for (const key of ['1', '9', 'Enter', 'Escape']) {
    assert.equal(questionShortcut({...cardKey, key, editing: true}), null, 'Text field input belongs to the editor');
    assert.equal(questionShortcut({...cardKey, key, isComposing: true}), null, 'Composition must never select or submit');
    assert.equal(questionShortcut({...cardKey, key, keyCode: 229}), null, 'Legacy IME key events must remain untouched');
  }
  assert.deepEqual(questionShortcut({...cardKey, key: 'Enter', editing: true, ctrlKey: true}), {type: 'continue'});
  assert.deepEqual(questionShortcut({...cardKey, key: 'Enter', editing: true, metaKey: true}), {type: 'continue'});
  assert.equal(questionShortcut({...cardKey, key: 'Enter', editing: true, shiftKey: true}), null, 'Multiline editing keeps Shift+Enter');
});

test('shortcuts select without submitting, preserve button activation, and ignore key repetition', () => {
  assert.deepEqual(questionShortcut({...cardKey, key: '2'}), {type: 'option', index: 1});
  assert.deepEqual(questionShortcut({...cardKey, key: 'Enter'}), {type: 'continue'});
  assert.equal(questionShortcut({...cardKey, key: 'Escape'}), null, 'Escape must not hide or discard the question');
  assert.equal(questionShortcut({...cardKey, key: 'Enter', button: true}), null, 'Enter on a page arrow must activate that button');
  for (const key of ['2', 'Enter', 'Escape']) assert.equal(questionShortcut({...cardKey, key, repeat: true}), null);
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const)
    assert.equal(questionShortcut({...cardKey, key: '2', [modifier]: true}), null, 'Modified digits belong to browser/editor shortcuts');
});
