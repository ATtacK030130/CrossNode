import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UserInputRecord, UserQuestion } from '../packages/contracts/src/user-input.ts';
import { conversationActivity, recordedActivity, teamConversationActivity } from '../packages/workbench/src/lib-agent-activity.ts';
import { setLocale } from '../packages/workbench/src/lib-i18n.ts';
import {
  currentQuestionRecord, emptyQuestionDraft, questionAnswers, questionAnswerText, questionsReady,
  selectQuestionCustom, selectQuestionOption,
} from '../packages/workbench/src/lib-user-questions.ts';

const choice: UserQuestion = {
  id: 'direction', question: 'Choose a direction', options: [{ label: 'A' }, { label: 'B' }],
  multi_select: false, allow_custom: true, secret: false,
};

test('single-choice answers switch between an option and a typed answer without losing the draft', () => {
  let draft = { ...emptyQuestionDraft(), custom: 'My own approach' };
  draft = selectQuestionOption(choice, draft, 'A');
  draft = selectQuestionOption(choice, draft, 'B');
  assert.deepEqual(questionAnswers([choice], { direction: draft }), [{ id: 'direction', selected: ['B'] }]);
  draft = selectQuestionCustom(choice, draft, true);
  assert.deepEqual(questionAnswers([choice], { direction: draft }), [{ id: 'direction', selected: [], custom: 'My own approach' }]);
  draft = selectQuestionOption(choice, draft, 'A');
  assert.deepEqual(questionAnswers([choice], { direction: draft }), [{ id: 'direction', selected: ['A'] }]);
  assert.equal(draft.custom, 'My own approach');
});

test('a submitted receipt bridges stale polling but cannot hide a newer cancellation', () => {
  const pending: UserInputRecord = {
    id: 'question', project_id: 'project', session_id: 'session', conversation_id: 'chat',
    team_id: null, member_id: null, job_id: null, provider: 'codex', native_tool: 'request_user_input',
    execution_node: 'local', status: 'pending', questions: [choice], answers: null,
    created_at: '2026-11-02T00:00:00.000Z', updated_at: '2026-11-02T00:00:00.000Z',
  };
  const answered: UserInputRecord = { ...pending, status: 'answered', answers: [{ id: choice.id, selected: ['A'] }], updated_at: '2026-11-02T00:00:01.000Z' };
  assert.equal(currentQuestionRecord(pending, answered), answered);
  const cancelled: UserInputRecord = { ...pending, status: 'cancelled', updated_at: '2026-11-02T00:00:02.000Z' };
  assert.equal(currentQuestionRecord(cancelled, answered), cancelled);
  assert.equal(currentQuestionRecord({ ...pending, id: 'another' }, answered).id, 'another');
});

test('multi-select supports several options plus custom input and removes unchecked choices', () => {
  const question = { ...choice, multi_select: true };
  let draft = selectQuestionOption(question, emptyQuestionDraft(), 'A');
  draft = selectQuestionOption(question, draft, 'B');
  draft = selectQuestionCustom(question, { ...draft, custom: 'C' }, true);
  assert.deepEqual(questionAnswers([question], { direction: draft }), [{ id: 'direction', selected: ['A', 'B'], custom: 'C' }]);
  draft = selectQuestionOption(question, draft, 'A');
  assert.deepEqual(questionAnswers([question], { direction: draft }), [{ id: 'direction', selected: ['B'], custom: 'C' }]);
});

test('free text remains usable when the native question has no options or custom flag', () => {
  const question = { ...choice, options: undefined, allow_custom: false };
  const drafts = { direction: { ...emptyQuestionDraft(), custom: 'Line 1\nLine 2' } };
  assert.equal(questionsReady([question], drafts), true);
  assert.deepEqual(questionAnswers([question], drafts), [{ id: 'direction', selected: [], custom: 'Line 1\nLine 2' }]);
});

test('all questions need an answer; blank or inactive custom drafts cannot be submitted', () => {
  const second = { ...choice, id: 'details', options: undefined };
  const selected = { ...emptyQuestionDraft(), selected: ['A'] };
  assert.equal(questionsReady([choice, second], { direction: selected }), false);
  assert.equal(questionsReady([choice], { direction: { ...emptyQuestionDraft(), custom: 'hidden draft' } }), false);
  assert.equal(questionsReady([second], { details: { ...emptyQuestionDraft(), custom: ' \n ' } }), false);
  assert.equal(questionsReady([choice, second], { direction: selected, details: { ...emptyQuestionDraft(), custom: 'details' } }), true);
});

test('question IDs keep the same answer text separate across multiple questions', () => {
  const second = { ...choice, id: 'second' };
  const drafts = { direction: { ...emptyQuestionDraft(), selected: ['A'] }, second: { ...emptyQuestionDraft(), selected: ['B'] } };
  assert.deepEqual(questionAnswers([choice, second], drafts), [
    { id: 'direction', selected: ['A'] }, { id: 'second', selected: ['B'] },
  ]);
});

test('resolved secret answers are masked in both selected and custom summaries', () => {
  const answer = { id: 'direction', selected: ['Private option'], custom: 'private-text' };
  assert.equal(questionAnswerText({ ...choice, secret: true }, answer), '••••••');
  assert.equal(questionAnswerText(choice, answer), 'Private option · private-text');
  assert.equal(questionAnswerText(choice, undefined), '');
});

test('native pending questions show waiting-for-answer activity in single and team conversations', () => {
  const session = { runtime: { waiting_for_input: true, inactivity_warning: true, activity: { phase: 'thinking' } } };
  try {
    for (const [locale, label] of [['zh-CN', '等待你的回答'], ['en', 'Waiting for your answer']] as const) {
      setLocale(locale);
      const single = conversationActivity({ status: 'running', session });
      assert.equal(single.phase, 'waiting_input');
      assert.equal(single.label, label);
      assert.equal(single.tone, 'wait');
      assert.equal(recordedActivity({phase: 'waiting_input'})?.label, label);
      assert.equal(teamConversationActivity({state: 'running', activity: {phase: 'waiting_input'}})?.label, label);
      assert.equal(conversationActivity({status: 'cancelled', session}).phase, 'cancelled');
    }
  } finally { setLocale('zh-CN'); }
});
