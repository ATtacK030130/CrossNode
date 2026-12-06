import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import {ProviderSubagents} from '../packages/agent-host/src/provider-subagents.ts';
import {nativeSubagentUpdateSchema} from '../packages/contracts/src/native-subagents.ts';

for (const version of ['0165', '0167']) {
  const fixture = JSON.parse(await fs.readFile(new URL('./fixtures/codex-subagent-lifecycle-' + version + '.json', import.meta.url), 'utf8'));
  test('official Codex ' + version + ' child notifications keep admitted work active and preserve the observed close outcome', () => {
    const tracker = new ProviderSubagents('codex', () => fixture.root, value => {
      if (value.method === 'crossnode/subagent') nativeSubagentUpdateSchema.parse(value.params);
    });
    const rootFinished: boolean[] = [];
    for (const {event} of fixture.events) {
      tracker.codex(event);
      if (event.method === 'turn/completed' && event.params.threadId === fixture.root) rootFinished.push(tracker.running);
      if (event.params.item?.tool === 'sendInput' && event.method === 'item/completed') {
        assert.equal(tracker.running, true, 'The prior completed snapshot is not the result of the admitted task');
        assert.equal(tracker.get(fixture.child)?.status, 'running');
      }
      if (event.params.item?.tool === 'closeAgent' && event.method === 'item/completed')
        assert.equal(tracker.get(fixture.child)?.status, 'cancelled', 'The older running snapshot must not replace the native interruption');
    }
    assert.deepEqual(rootFinished, [true, true, false]);
    assert.equal(tracker.children.size, 1, 'collab spawn records ownership even without a child thread/started event');
    assert.equal(tracker.running, false);
  });

  test('official Codex ' + version + ' close acknowledgement before child termination still waits for the native turn', () => {
    const events = fixture.events.map((row: {event: Record<string, any>}) => row.event);
    const acknowledgement = events.findIndex((event: Record<string, any>) => event.method === 'item/completed' && event.params.item?.tool === 'closeAgent');
    const stopped = events.findIndex((event: Record<string, any>) => event.method === 'turn/completed' && event.params.threadId === fixture.child && event.params.turn.status === 'interrupted');
    [events[acknowledgement], events[stopped]] = [events[stopped], events[acknowledgement]];
    const tracker = new ProviderSubagents('codex', () => fixture.root, () => {});
    for (const event of events) {
      tracker.codex(event);
      if (event.method === 'item/completed' && event.params.item?.tool === 'closeAgent') assert.equal(tracker.running, true);
      if (event.method === 'turn/completed' && event.params.threadId === fixture.child && event.params.turn.status === 'interrupted')
        assert.equal(tracker.running, false);
    }
  });
}

const collab = (method: string, tool: string, id: string, turnId: string, status = 'completed', snapshot = 'completed') => ({
  method, params: {threadId: 'root', turnId, item: {id, type: 'collabAgentToolCall', tool, status,
    senderThreadId: 'root', receiverThreadIds: ['child'], agentsStates: {child: {status: snapshot, message: 'Previous task result'}}}},
});
const turn = (method: string, id: string, status = 'completed') => ({method, params: {threadId: 'child', turn: {id, status}}});

test('a queued child input keeps the parent open between old completion and the next turn without admitting old tool calls', () => {
  const tracker = new ProviderSubagents('codex', () => 'root', () => {});
  tracker.codex(collab('item/completed', 'spawnAgent', 'spawn', 'root-1', 'completed', 'pendingInit'));
  tracker.codex(turn('turn/started', 'child-1', 'inProgress'));
  tracker.codex(collab('item/started', 'sendInput', 'input', 'root-2', 'inProgress', 'running'));
  tracker.codex(collab('item/completed', 'sendInput', 'input', 'root-2', 'completed', 'running'));
  assert.equal(tracker.matchesTurn('child', 'child-1'), true, 'The current child turn retains its own authority');
  tracker.codex(turn('turn/completed', 'child-1'));
  assert.equal(tracker.running, true);
  assert.equal(tracker.get('child')?.can_stop, false, 'No active new native turn has been observed to interrupt');
  assert.equal(tracker.matchesTurn('child', 'child-1'), false);
  tracker.codex(turn('turn/started', 'child-1', 'inProgress'));
  assert.equal(tracker.matchesTurn('child', 'child-1'), false, 'A duplicate old start cannot consume the admitted task');
  tracker.codex(turn('turn/started', 'child-2', 'inProgress'));
  assert.equal(tracker.matchesTurn('child', 'child-2'), true);
  tracker.codex(turn('turn/completed', 'child-2'));
  assert.equal(tracker.running, false);
  tracker.codex(collab('item/completed', 'sendInput', 'input', 'root-2'));
  assert.equal(tracker.running, false, 'Duplicate original admission cannot start another task');
  tracker.codex(collab('item/started', 'sendInput', 'input', 'root-3', 'inProgress'));
  tracker.codex(collab('item/completed', 'sendInput', 'input', 'root-3'));
  assert.equal(tracker.running, true, 'Native call IDs in another parent turn remain independent');
  tracker.end('unknown');
  assert.equal(tracker.running, false);
});

test('a child that finishes before the input receipt is not revived, and a failed admission creates no work', () => {
  const tracker = new ProviderSubagents('codex', () => 'root', () => {});
  tracker.codex(collab('item/completed', 'spawnAgent', 'spawn', 'root-1', 'completed', 'pendingInit'));
  tracker.codex(turn('turn/started', 'child-1'));
  tracker.codex(turn('turn/completed', 'child-1'));
  tracker.codex(collab('item/started', 'sendInput', 'input', 'root-2', 'inProgress'));
  tracker.codex(turn('turn/started', 'child-2'));
  tracker.codex(turn('turn/completed', 'child-2'));
  tracker.codex(collab('item/completed', 'sendInput', 'input', 'root-2'));
  assert.equal(tracker.running, false);
  tracker.codex(collab('item/started', 'sendInput', 'failed', 'root-3', 'inProgress'));
  tracker.codex(collab('item/completed', 'sendInput', 'failed', 'root-3', 'failed'));
  assert.equal(tracker.running, false);
});
