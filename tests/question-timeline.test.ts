import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {UserInputRecord} from '../packages/contracts/src/user-input.ts';
import type {AssistantOutput} from '../packages/contracts/src/assistant-output.ts';
import {replyTimelineParts, type Interjection} from '../packages/workbench/src/lib-interjection-transcript.ts';
import {teamQuestionTimeline} from '../packages/workbench/src/lib-question-timeline.ts';

const question = (id: string, patch: Partial<UserInputRecord> = {}): UserInputRecord => ({
  id, project_id:'project', conversation_id:'chat', session_id:'turn', team_id:null, member_id:null, job_id:null,
  provider:'dsh', native_tool:'question', execution_node:'local', status:'pending', questions:[{
    id:'choice', question:'Continue?', multi_select:false,allow_custom:true,secret:false,
  }], answers:null,created_at:'2026-11-02T01:00:02Z',updated_at:'2026-11-02T01:00:02Z',...patch,
});
const output = (anchors = [{id:'q',message_id:'answer' as string|null,offset:6}]): AssistantOutput => ({
  version:1,status:'completed',truncated:false,final_message_id:'answer',
  messages:[{id:'answer',text:'beforeafter',channel:'answer',status:'complete',basis:'protocol'}],
  question_anchors:anchors,
});

test('answering a question keeps it between the original assistant text and the follow-up response', () => {
  for (const status of ['pending','answered','cancelled'] as const) {
    const parts = replyTimelineParts({text:'beforeafter',output:output(),items:[],sessionId:'turn',questions:[question('q',{status})]});
    assert.deepEqual(parts.map(part=>part.kind === 'reply' ? part.text : part.item.id),['before','q','after']);
    assert.equal(parts[1].kind,'question');
    assert.equal(parts.at(-1)?.kind,'reply');
  }
});

test('multiple same-position questions retain chronology and do not cross session boundaries', () => {
  const source = output([{id:'later',message_id:'answer',offset:6},{id:'earlier',message_id:'answer',offset:6}]);
  const parts = replyTimelineParts({text:'beforeafter',output:source,items:[],sessionId:'turn',questions:[
    question('later',{created_at:'2026-11-02T01:00:03Z'}),question('earlier'),question('foreign',{session_id:'other-turn'}),
  ]});
  assert.deepEqual(parts.filter(part=>part.kind === 'question').map(part=>part.item.id),['earlier','later']);
  assert.equal(parts.filter(part=>part.kind === 'reply').map(part=>part.text).join(''),'beforeafter');
});

test('native user-input and Agent question anchors share one transcript and keep images only once', () => {
  const source = output();
  source.input_anchors=[{id:'interjection',message_id:'answer',offset:3}];
  source.images=[{id:'image',status:'generating',started_at:'now',updated_at:'now'}];
  const item = {id:'interjection',status:'accepted',delivery:'current_turn',target_session_id:'turn',delivered_session_id:'turn'} as Interjection;
  const parts = replyTimelineParts({text:'beforeafter',output:source,items:[item],sessionId:'turn',questions:[question('q')]});
  assert.deepEqual(parts.map(part=>part.kind==='reply'?part.text:part.item.id),['bef','interjection','ore','q','after']);
  assert.equal(parts.filter(part=>part.kind==='reply').flatMap(part=>part.output?.images??[]).length,1);
  assert.ok(parts.filter(part=>part.kind==='reply').every(part=>!part.output?.question_anchors && !part.output?.input_anchors));
});

test('old records without usable output anchors stay before their own reply instead of below the whole conversation', () => {
  for (const source of [undefined,output([]),output([{id:'q',message_id:'missing',offset:1}])]) {
    const parts=replyTimelineParts({text:'beforeafter',output:source,items:[],sessionId:'turn',questions:[question('q',{status:'answered'})]});
    assert.equal(parts.filter(part=>part.kind !== 'reply' || !!part.text)[0].kind,'question');
    assert.equal(parts.filter(part=>part.kind==='reply').map(part=>part.text).join(''),'beforeafter');
  }
});

test('shared text offsets use native event order instead of putting every user insertion before the question', () => {
  const source=output();
  source.question_anchors![0].event_sequence=11;
  source.input_anchors=[{id:'interjection',message_id:'answer',offset:6,event_sequence:12}];
  const item={id:'interjection',status:'accepted',delivery:'current_turn',target_session_id:'turn',delivered_session_id:'turn',created_at:'2026-11-02T01:00:01Z'} as Interjection;
  const parts=replyTimelineParts({text:'beforeafter',output:source,items:[item],sessionId:'turn',questions:[question('q')]});
  assert.deepEqual(parts.filter(part=>part.kind!=='reply').map(part=>part.item.id),['q','interjection']);
  delete source.question_anchors![0].event_sequence;
  delete source.input_anchors![0].event_sequence;
  const legacy=replyTimelineParts({text:'beforeafter',output:source,items:[{...item,created_at:'2026-11-02T01:00:03Z'}],sessionId:'turn',questions:[question('q')]});
  assert.deepEqual(legacy.filter(part=>part.kind!=='reply').map(part=>part.item.id),['q','interjection']);
});

test('worker and child-agent questions occupy main chat time positions without borrowing the lead identity', () => {
  const messages=[
    {id:'owner',role:'user',session_id:null,created_at:'2026-11-02T01:00:01Z'},
    {id:'lead-reply',role:'assistant',session_id:'lead-turn',created_at:'2026-11-02T01:00:04Z'},
  ];
  const worker=question('worker-q',{session_id:'worker-turn',member_id:'worker',team_id:'team',source:{provider:'dsh',native_id:'child',root_native_id:'root',title:'Review'} as any});
  const timeline=teamQuestionTimeline(messages,[worker,question('lead-q',{session_id:'lead-turn'})]);
  assert.deepEqual(timeline.map(entry=>entry.item.id),['owner','worker-q','lead-reply']);
  const entry=timeline[1];
  assert.equal(entry.kind,'question');
  if(entry.kind==='question') {assert.equal(entry.item.member_id,'worker');assert.equal(entry.item.source?.native_id,'child');}
});

test('pagination leaves resolved off-page questions with their history while pending questions remain reachable', () => {
  const messages=[{id:'new',role:'assistant',session_id:'new-turn',created_at:'2026-11-02T02:00:00Z'}];
  const timeline=teamQuestionTimeline(messages,[question('old',{status:'answered'}),question('waiting')]);
  assert.deepEqual(timeline.map(entry=>entry.item.id),['waiting','new']);
  const expanded=teamQuestionTimeline([{id:'old-message',role:'user',session_id:null,created_at:'2026-11-02T01:00:00Z'},...messages],[question('old',{status:'answered'})]);
  assert.deepEqual(expanded.map(entry=>entry.item.id),['old-message','old','new']);
});
