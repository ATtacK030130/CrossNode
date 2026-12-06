import type {UserInputRecord} from '../../contracts/src/user-input.ts';

type Message = {id: string; role: string; session_id: string | null; created_at: string};

/** Worker questions need their own timeline entry when their output is not in the lead chat. */
export function teamQuestionTimeline<T extends Message>(messages: readonly T[], questions: readonly UserInputRecord[]) {
  type Entry = {kind: 'message'; item: T} | {kind: 'question'; item: UserInputRecord};
  const sessions = new Set(messages.filter(item => item.role === 'assistant').map(item => item.session_id));
  const firstTime = messages[0]?.created_at;
  const standalone = questions.filter(question => !question.session_id || !sessions.has(question.session_id))
    .filter(question => question.status === 'pending' || !firstTime || question.created_at >= firstTime)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const entries: Entry[] = [];
  let cursor = 0;
  for (const message of messages) {
    while (cursor < standalone.length && standalone[cursor].created_at <= message.created_at)
      entries.push({kind:'question',item:standalone[cursor++]});
    entries.push({kind:'message',item:message});
  }
  for (; cursor < standalone.length; cursor++) entries.push({kind:'question',item:standalone[cursor]});
  return entries;
}
