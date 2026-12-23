import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NativeSubagentRecord } from '../packages/contracts/src/native-subagents.ts';
import { buildSteps } from '../packages/workbench/src/lib-steps.ts';
import {
  filterSubagents, orderedSubagents, resolveSubagentRailLayout,
  SUBAGENT_CHAT_COLUMN_WIDTH, SUBAGENT_COMPACT_MAX_WIDTH, SUBAGENT_RAIL_EDGE,
  SUBAGENT_RAIL_GAP, SUBAGENT_RAIL_WIDTH,
  subagentAncestors, subagentCounts, subagentElapsed,
  subagentGroups, subagentNeedsAttention, indexSubagents, subagentStepEvents,
  createWorkKeys, subagentModel, subagentTranscript,
  mergeSubagentEvents, subagentPollIntervalMs, subagentRefreshErrorCode, subagentStopKey,
} from '../packages/workbench/src/lib-native-subagents.ts';

function task(id: string, changes: Partial<NativeSubagentRecord> = {}): NativeSubagentRecord {
  return {id, project_id: 'project', session_id: 'session', conversation_id: 'chat', team_id: null, member_id: null,
    owner_name: 'Codex', provider: 'codex', native_id: id, parent_native_id: 'root', root_native_id: 'root',
    title: id, task: '', model: null, status: 'running', activity: '', output: '',
    started_at: '2026-11-02T10:00:00.000Z', updated_at: '2026-11-02T10:00:20.000Z', ended_at: null,
    can_stop: true, execution_node: 'local', ...changes};
}

test('subagent display order does not jump when updates arrive in a different order', () => {
  const a = task('a'), b = task('b', {started_at: '2026-11-02T10:00:01.000Z'});
  assert.deepEqual(orderedSubagents([b,a]).map(item => item.id), ['a','b']);
  assert.deepEqual(orderedSubagents([b,{...a, updated_at:'2026-11-02T10:09:00.000Z'}]).map(item => item.id), ['a','b']);
  assert.deepEqual([b,a].map(item => item.id), ['b','a']);
});

test('active, ended and attention counts exclude failed and unknown terminal subagents', () => {
  const records = [task('running'), task('input',{status:'waiting_input'}), task('approval',{status:'waiting_approval'}),
    task('done',{status:'completed'}), task('failed',{status:'failed'}), task('stopped',{status:'cancelled'}), task('unknown',{status:'unknown'})];
  assert.deepEqual(subagentCounts(records), {total:7,active:3,ended:4,attention:2});
  assert.equal(subagentNeedsAttention(records[3]),false);
  assert.equal(subagentNeedsAttention(records[4]),false);
  assert.equal(subagentNeedsAttention(records[6]),false);
  assert.equal(filterSubagents(records,'attention','').length,2);
  assert.equal(filterSubagents(records,'running','').length,3);
  assert.equal(filterSubagents(records,'ended','').length,4);
});

test('search matches task names and ownership without hiding matching ended records', () => {
  const records = [task('one',{title:'API boundary',owner_name:'Claude Code',status:'completed'}),task('two',{title:'Style review',owner_name:'Codex'})];
  assert.deepEqual(filterSubagents(records,'all','CLAUDE api').map(item=>item.id), ['one']);
  assert.equal(filterSubagents(records,'running','claude').length,0);
  assert.equal(filterSubagents(records,'all','does-not-exist').length,0);
});

test('finished durations stop changing while running durations advance', () => {
  const now = Date.parse('2026-11-02T10:02:05.000Z');
  assert.equal(subagentElapsed(task('live'),now),'2m 05s');
  assert.equal(subagentElapsed(task('done',{status:'completed',ended_at:'2026-11-02T10:00:24.000Z'}),now),'24s');
  assert.equal(subagentElapsed(task('unknown',{status:'unknown'}),now),'20s');
  assert.equal(subagentElapsed(task('live'),now+3600000),'1h 02m');
  assert.equal(subagentElapsed(task('bad',{started_at:'invalid'}),now),'—');
  assert.equal(subagentElapsed(task('future'),0),'0s');
});

test('team members with the same display name remain separate groups', () => {
  const records = [task('a',{member_id:'lead',owner_name:'Codex'}),task('b',{member_id:'reviewer',owner_name:'Codex'}),task('c',{member_id:'lead',owner_name:'Codex'})];
  assert.deepEqual(subagentGroups(records,true).map(group=>[group.id,group.records.length]),[['lead',2],['reviewer',1]]);
  assert.equal(subagentGroups(records,false).length,1);
});

test('native parent identities are matched only inside the owning session', () => {
  const parent = task('parent',{native_id:'native-parent'});
  const unrelated = task('unrelated',{session_id:'other-session',native_id:'native-parent'});
  const child = task('child',{parent_native_id:'native-parent'});
  const grandchild = task('grandchild',{parent_native_id:'child'});
  assert.deepEqual(subagentAncestors(grandchild,[unrelated,parent,child,grandchild]).map(row=>row.id),['parent','child']);
  assert.deepEqual(subagentAncestors(child,[unrelated,child]),[]);
});

test('a malformed ancestry cycle cannot block rendering the task list', () => {
  const a = task('a',{parent_native_id:'b'}), b=task('b',{parent_native_id:'a'});
  assert.deepEqual(subagentAncestors(a,[a,b]).map(row=>row.id),['b']);
});

test('large task lists keep all records searchable instead of limiting execution or visibility', () => {
  const records = Array.from({length:500},(_,index)=>task(String(index),{title:`Review module ${index}`,status:index%2?'completed':'running'}));
  assert.equal(filterSubagents(records,'all','').length,500);
  assert.equal(filterSubagents(records,'running','').length,250);
  assert.deepEqual(filterSubagents(records,'all','module 499').map(item=>item.id),['499']);
});

test('hierarchy index counts only direct children of the same native session', () => {
  const parent = task('parent'), child = task('child',{parent_native_id:'parent'}), nested = task('nested',{parent_native_id:'child'});
  const unrelated = task('other',{session_id:'another',parent_native_id:'parent'});
  const index = indexSubagents([parent,child,nested,unrelated]);
  assert.equal(index.children.get('parent'),1);
  assert.equal(index.children.get('child'),1);
  assert.deepEqual(index.ancestors.get('nested')?.map(item=>item.id),['parent','child']);
  assert.deepEqual(index.ancestors.get('other'),[]);
});

test('detail event extraction unwraps the native subagent envelope for existing execution rendering', () => {
  const native = {type:'assistant',message:{content:[{type:'tool_use',id:'read',name:'Read',input:{file_path:'app.ts'}}]}};
  const [row] = subagentStepEvents([{sequence:10,kind:'native.event',payload:{native:{method:'crossnode/subagentEvent',params:{native_id:'child',event:native}}}}]);
  assert.deepEqual(row.payload,{native});
  assert.deepEqual(subagentStepEvents([{sequence:11,kind:'native.event',payload:{native}}])[0].payload,{native});
});

test('DSH child detail pairs native tool calls and results without displaying them as unfinished', () => {
  const raw = [
    {type:'tool/call',data:{callId:'read',name:'files_read',arguments:JSON.stringify({paths:['app.ts']})}},
    {type:'tool/result',data:{message:{role:'tool',toolCallId:'read',content:[{type:'text',text:'Read complete'}],isError:false}}},
  ].map((event, sequence) => ({sequence,kind:'native.event',payload:{native:{method:'crossnode/subagentEvent',params:{native_id:'dsh-child',event}}}}));
  const steps=buildSteps('dsh',subagentStepEvents(raw),true);
  assert.equal(steps.length,1);assert.equal(steps[0].status,'ok');assert.equal(steps[0].target,'app.ts');
});

test('detail event merging retains contiguous intervals when latest page shifts forward (no #201 gap) and detects burst gaps', () => {
  const mk = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ sequence: from + i }));
  // Initial load gets 201..400, loadOlder gets 1..200, then event 401 arrives and refresh returns 202..401.
  let loaded = mergeSubagentEvents([], mk(201, 400)).events;
  loaded = mergeSubagentEvents(mk(1, 200), loaded).events;
  const afterRefresh = mergeSubagentEvents(loaded, mk(202, 401));
  assert.equal(afterRefresh.events.length, 401);
  assert.equal(afterRefresh.events[200]!.sequence, 201, 'Boundary event #201 must never disappear');
  assert.equal(afterRefresh.gapAfter, null);
  assert.equal(afterRefresh.gapBefore, null);

  // Burst of >200 new events detects exact missing range so the caller can backfill.
  const burst = mergeSubagentEvents(afterRefresh.events, mk(650, 849));
  assert.equal(burst.gapAfter, 401);
  assert.equal(burst.gapBefore, 650);
});

test('stop keys are scoped per attempt and polling stops when compact/hidden or live-idle', () => {
  const a1 = task('child', { attempt_seq: 1, attempt_id: 'run-1' });
  const a2 = task('child', { attempt_seq: 2, attempt_id: 'run-2' });
  assert.notEqual(subagentStopKey(a1), subagentStopKey(a2));

  assert.equal(subagentPollIntervalMs({ hidden: true, hasActive: true, streamLive: true }), null);
  assert.equal(subagentPollIntervalMs({ hidden: true, hasActive: true, streamLive: false }), null);
  assert.equal(subagentPollIntervalMs({ hidden: false, hasActive: false, streamLive: true }), null);
  assert.equal(subagentPollIntervalMs({ hidden: false, hasActive: true, streamLive: true }), 15000);
  assert.equal(subagentPollIntervalMs({ hidden: false, hasActive: false, streamLive: false }), 5000);
  assert.equal(subagentPollIntervalMs({ hidden: false, hasActive: false, streamLive: true, hasError: true }), 5000);
  assert.equal(subagentPollIntervalMs({ hidden: false, hasActive: true, streamLive: true, hasError: true }), 5000);
  assert.equal(subagentPollIntervalMs({ hidden: true, hasActive: false, streamLive: true, hasError: true }), null);

  assert.equal(subagentRefreshErrorCode({ code: 'TRANSPORT_UNKNOWN', httpStatus: null }), 'TRANSPORT_UNKNOWN');
  assert.equal(subagentRefreshErrorCode({ code: 'HTTP_ERROR', httpStatus: 503 }), 'HTTP_ERROR 503');
  assert.equal(subagentRefreshErrorCode(undefined), '');
});

test('hierarchy index resolves parent aliases inside the same session without crossing sessions', () => {
  const parent = task('p', { session_id: 'turn-1', native_id: 'tool-p', aliases: ['task-p'] });
  const child = task('c', { session_id: 'turn-1', native_id: 'task-c', parent_native_id: 'task-p' });
  const otherSession = task('o', { session_id: 'turn-2', native_id: 'task-o', parent_native_id: 'task-p' });
  const index = indexSubagents([parent, child, otherSession]);
  assert.equal(index.children.get('p'), 1);
  assert.deepEqual(index.ancestors.get('c')?.map(item => item.id), ['p']);
  assert.deepEqual(index.ancestors.get('o'), []);
});

test('subagent rail layout anchors at fixed gap with zero wide-screen shift and continuous narrowing', () => {
  const chatPad = 24;
  const scrollbar = 12;
  const neededRight = SUBAGENT_RAIL_GAP + SUBAGENT_RAIL_WIDTH + SUBAGENT_RAIL_EDGE;
  const maxReserve = neededRight - chatPad;

  // Compact & empty states never reserve horizontal space.
  assert.deepEqual(resolveSubagentRailLayout({ width: SUBAGENT_COMPACT_MAX_WIDTH, hasTasks: true, chatPad, scrollbar }), {
    compact: true,
    reserve: 0,
    railLeft: null,
  });
  assert.deepEqual(resolveSubagentRailLayout({ width: 1600, hasTasks: false, chatPad, scrollbar }), {
    compact: false,
    reserve: 0,
    railLeft: null,
  });

  // Wide screens keep the 760px chat column centered (reserve === 0) and anchor rail at exact gap.
  for (const width of [1368, 1600, 1920]) {
    const layout = resolveSubagentRailLayout({ width, hasTasks: true, chatPad, scrollbar });
    assert.equal(layout.compact, false);
    assert.equal(layout.reserve, 0);
    const usable = width - scrollbar;
    const colRight = (usable + SUBAGENT_CHAT_COLUMN_WIDTH) / 2;
    assert.equal(layout.railLeft, colRight + SUBAGENT_RAIL_GAP);
    assert.ok(usable - (layout.railLeft! + SUBAGENT_RAIL_WIDTH) >= SUBAGENT_RAIL_EDGE);
  }

  // Medium & tight non-compact widths glide continuously without jumps and keep gap/edge exact.
  const widths = [961, 1020, 1094, 1100, 1200, 1279.33, 1364, 1368, 1600];
  let prevReserve = Infinity;
  for (const width of widths) {
    const layout = resolveSubagentRailLayout({ width, hasTasks: true, chatPad, scrollbar });
    assert.equal(layout.compact, false);
    assert.ok(layout.reserve <= prevReserve, `reserve should decrease monotonically as width increases (${width})`);
    assert.ok(layout.reserve >= 0 && layout.reserve <= maxReserve);
    prevReserve = layout.reserve;

    const usable = width - scrollbar;
    const available = usable - 2 * chatPad - layout.reserve;
    const colWidth = Math.min(SUBAGENT_CHAT_COLUMN_WIDTH, available);
    const colRight = chatPad + (available + colWidth) / 2;
    assert.ok(Math.abs(layout.railLeft! - (colRight + SUBAGENT_RAIL_GAP)) <= 0.02);
    const rightSpace = usable - (layout.railLeft! + SUBAGENT_RAIL_WIDTH);
    assert.ok(rightSpace >= SUBAGENT_RAIL_EDGE - 0.02);
    if (width <= 1368) {
      assert.ok(Math.abs(rightSpace - SUBAGENT_RAIL_EDGE) <= 0.02);
    }
  }

  // Narrowest non-compact width caps reserve at maxReserve so left padding stays at chatPad.
  assert.equal(resolveSubagentRailLayout({ width: 961, hasTasks: true, chatPad, scrollbar }).reserve, maxReserve);
});

const child = (sequence: number, event: unknown) => ({sequence, kind: 'native.event', payload: {native: {method: 'crossnode/subagentEvent', params: {native_id: 'child', event}}}});
const transcript = (events: ReturnType<typeof child>[], output = '', finished = true) =>
  subagentTranscript(subagentStepEvents(events), {output, finished});
const claudeText = (sequence: number, text: string) => child(sequence, {type: 'assistant', message: {model: 'claude-opus-5-6', content: [{type: 'text', text}]}});

test('a subagent transcript keeps every text in place and ends in its answer, without repeating the recorded output', () => {
  const claude = transcript([claudeText(3, 'Looking.'), child(4, {type: 'user', message: {content: [{type: 'text', text: 'summary'}]}}), claudeText(9, 'Found **it**.')], 'Found **it**.');
  assert.deepEqual(claude.messages.map(m => [m.text, m.event_sequence, m.channel]), [['Looking.', 3, 'progress'], ['Found **it**.', 9, 'answer']]);
  assert.equal(claude.final_message_id, claude.messages[1]!.id);
  // Outputs that join every message, seen when only the last page is loaded.
  assert.equal(transcript([claudeText(9, 'Second')], 'First\n\nSecond').messages.length, 1);
  // Status snapshots from an older Host are not text.
  assert.equal(transcript([{sequence: 1, kind: 'native.event', payload: {native: {method: 'crossnode/subagent', params: {native_id: 'child', output: 'x'}}}} as any]).messages.length, 0);

  const codex = [child(1, {method: 'item/agentMessage/delta', params: {itemId: 'm', delta: 'Hel'}}), child(2, {method: 'item/agentMessage/delta', params: {itemId: 'm', delta: 'lo'}})];
  assert.deepEqual(transcript(codex, '', false).messages.map(m => [m.text, m.status, m.event_sequence]), [['Hello', 'streaming', 1]]);
  codex.push(child(3, {method: 'item/completed', params: {item: {type: 'agentMessage', id: 'm', text: 'Hello.'}}}));
  assert.deepEqual(transcript(codex, 'Hello.', false).messages.map(m => [m.text, m.status, m.event_sequence]), [['Hello.', 'complete', 1]]);

  const dsh = transcript([child(5, {type: 'assistant/message', data: {message: {content: [{type: 'reasoning', text: 'hidden'}, {type: 'text', text: 'Done'}]}}})], 'Done');
  assert.deepEqual(dsh.messages.map(m => m.text), ['Done']);
});

test('a runtime that reports no text of its own shows its recorded output as the reply', () => {
  const tool = child(1, {method: 'session/update', params: {update: {sessionUpdate: 'tool_call', toolCallId: 't', name: 'x', status: 'completed'}}});
  assert.deepEqual(transcript([tool], 'Report').messages.map(m => [m.text, m.event_sequence]), [['Report', undefined]]);
  assert.deepEqual(transcript([tool]).messages, []);
});

test('the model comes from the replies when the record never learned it', () => {
  assert.equal(subagentModel(subagentStepEvents([claudeText(1, 'a')])), 'claude-opus-5-6');
  assert.equal(subagentModel([]), null);
});

test('work blocks keep their identity through first operations, settling and earlier pages', () => {
  const keys = createWorkKeys(), work = (...ids: string[]) => ({kind: 'steps', steps: ids.map(id => ({id}))}), message = {kind: 'message'};
  const [first, , waiting] = keys([work('c'), message, work()]);
  assert.deepEqual(keys([work('c'), message, work('d')]), [first, undefined, waiting], 'the live row receives its first operation in place');
  const older = keys([work('a'), message, work('b', 'c'), message, work('d', 'e'), message, work()]);
  assert.equal(older[2], first);
  assert.equal(older[4], waiting);
  assert.equal(new Set(older.filter(Boolean)).size, 4);
});
