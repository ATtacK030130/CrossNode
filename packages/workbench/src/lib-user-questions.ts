import type { AsyncUserInputQuestion } from '../../contracts/src/assistant-output.ts';
import type { UserAnswer, UserInputRecord, UserQuestion } from '../../contracts/src/user-input.ts';

export type QuestionDraft = { selected: string[]; custom: string; customSelected: boolean };
export type QuestionDrafts = Record<string, QuestionDraft>;
export const emptyQuestionDraft = (): QuestionDraft => ({
  selected: [],
  custom: '',
  customSelected: false,
});

export function selectQuestionOption(
  question: UserQuestion,
  draft: QuestionDraft,
  label: string,
): QuestionDraft {
  if (!question.multi_select) return { ...draft, selected: [label], customSelected: false };
  return {
    ...draft,
    selected: draft.selected.includes(label)
      ? draft.selected.filter((value) => value !== label)
      : [...draft.selected, label],
  };
}

export function selectQuestionCustom(
  question: UserQuestion,
  draft: QuestionDraft,
  selected: boolean,
): QuestionDraft {
  return {
    ...draft,
    customSelected: selected,
    selected: selected && !question.multi_select ? [] : draft.selected,
  };
}

export function questionAnswers(questions: UserQuestion[], drafts: QuestionDrafts): UserAnswer[] {
  return questions.map((question) => {
    const draft = drafts[question.id] ?? emptyQuestionDraft();
    const custom =
      !question.options?.length || (question.allow_custom && draft.customSelected)
        ? draft.custom
        : '';
    return { id: question.id, selected: draft.selected, ...(custom.trim() ? { custom } : {}) };
  });
}

export function questionsReady(questions: UserQuestion[], drafts: QuestionDrafts): boolean {
  return questionAnswers(questions, drafts).every(
    (answer) => answer.selected.length > 0 || !!answer.custom?.trim(),
  );
}

/** Editing the visible custom field is itself the choice; no extra radio click is needed. */
export function typeQuestionAnswer(
  question: UserQuestion,
  draft: QuestionDraft,
  text: string,
): QuestionDraft {
  return { ...selectQuestionCustom(question, draft, true), custom: text };
}

export function questionProgress(questions: UserQuestion[], drafts: QuestionDrafts) {
  const completed = questionAnswers(questions, drafts).map(
    (answer) => answer.selected.length > 0 || !!answer.custom?.trim(),
  );
  return {
    completed,
    answered: completed.filter(Boolean).length,
    firstUnanswered: completed.indexOf(false),
  };
}

/** Card-local shortcuts never consume text entry, composition, or a button's own Enter. */
export function questionShortcut(input: {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  editing: boolean;
  button: boolean;
}): { type: 'option'; index: number } | { type: 'continue' } | null {
  if (input.isComposing || input.keyCode === 229 || input.repeat) return null;
  if (
    input.key === 'Enter' &&
    !input.altKey &&
    !input.shiftKey &&
    (!input.editing || input.ctrlKey || input.metaKey) &&
    (!input.button || input.ctrlKey || input.metaKey)
  )
    return { type: 'continue' };
  if (
    !input.editing &&
    !input.ctrlKey &&
    !input.metaKey &&
    !input.altKey &&
    !input.shiftKey &&
    /^[1-9]$/.test(input.key)
  )
    return { type: 'option', index: Number(input.key) - 1 };
  return null;
}

/** Secret answers must not leak through summaries or accessible names. */
export function questionAnswerText(question: UserQuestion, answer: UserAnswer | undefined): string {
  if (!answer) return '';
  if (question.secret) return '••••••';
  return [...answer.selected, ...(answer.custom ? [answer.custom] : [])].join(' · ');
}

/** A successful reply bridges a stale poll; later server facts always win. */
export function currentQuestionRecord(
  record: UserInputRecord,
  receipt: UserInputRecord | null,
): UserInputRecord {
  if (!receipt || receipt.id !== record.id || receipt.project_id !== record.project_id)
    return record;
  if (
    record.updated_at > receipt.updated_at ||
    (record.status !== 'pending' && record.updated_at === receipt.updated_at)
  )
    return record;
  return receipt;
}

/** Convert provider async questions (`request_user_input_async`) into UserQuestion form items. */
export function asyncQuestionsToUserQuestions(
  questions: ReadonlyArray<AsyncUserInputQuestion>,
): UserQuestion[] {
  return questions.map((item, index) => ({
    id: String(index),
    question: item.title,
    ...(item.options?.length ? { options: item.options.map((label) => ({ label })) } : {}),
    multi_select: false,
    allow_custom: true,
    secret: false,
  }));
}

/** Format user selections for an async question card into a steer/follow-up user message. */
export function formatAsyncQuestionReply(
  questions: ReadonlyArray<AsyncUserInputQuestion>,
  drafts: QuestionDrafts,
): string {
  const userQuestions = asyncQuestionsToUserQuestions(questions);
  const answers = questionAnswers(userQuestions, drafts);
  const entries = userQuestions
    .map((q, index) => ({
      index,
      title: q.question,
      text: questionAnswerText(q, answers[index]).trim(),
    }))
    .filter((entry) => entry.text.length > 0);
  if (!entries.length) return '';
  if (userQuestions.length === 1) return entries[0].text;
  return entries.map((entry) => `${entry.index + 1}. ${entry.title}: ${entry.text}`).join('\n');
}
