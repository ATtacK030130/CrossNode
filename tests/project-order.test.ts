import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropSlot, edgeScrollStep, moveProject, moveToSlot, orderProjects, shiftProject } from '../packages/workbench/src/lib-project-order.ts';

const p = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (items: Array<{ id: string }>) => items.map((item) => item.id);

test('saved order wins; projects it has never seen keep their order at the end; stale ids are ignored', () => {
  assert.deepEqual(ids(orderProjects(p('work', 'dash', 'test', 'new'), ['test', 'gone', 'work', 'dash'])), ['test', 'work', 'dash', 'new']);
  assert.deepEqual(ids(orderProjects(p('a', 'b'), [])), ['a', 'b']);
});

test('dropping before or after a folder moves only the dragged one', () => {
  const order = ['work', 'dash', 'test'];
  assert.deepEqual(moveProject(order, 'test', 'work', 'before'), ['test', 'work', 'dash']);
  assert.deepEqual(moveProject(order, 'work', 'test', 'after'), ['dash', 'test', 'work']);
  assert.deepEqual(moveProject(order, 'work', 'dash', 'before'), order, 'dropping in place changes nothing');
  assert.deepEqual(moveProject(order, 'work', 'work', 'after'), order);
  assert.deepEqual(moveProject(order, 'missing', 'work', 'before'), order);
});

test('the second folder can take first place, and the last can reach the top', () => {
  const order = ['work', 'agent', 'dash', 'test'];
  // Folder heads at y = 100, 300, 500, 700 (midpoints). Above the first midpoint is slot 0,
  // including the section head and the gap above the first folder.
  const mids = [100, 300, 500, 700];
  assert.equal(dropSlot(mids, 20, 1), 0);
  assert.equal(dropSlot(mids, 95, 1), 0);
  assert.deepEqual(moveToSlot(order, 'agent', 0), ['agent', 'work', 'dash', 'test']);
  assert.deepEqual(moveToSlot(order, 'test', 0), ['test', 'work', 'agent', 'dash']);
  assert.deepEqual(moveToSlot(order, 'work', 4), ['agent', 'dash', 'test', 'work']);
  assert.deepEqual(moveToSlot(order, 'work', 3), ['agent', 'dash', 'work', 'test']);
  // Slots right around the dragged folder would not move it, so no line is shown.
  assert.equal(dropSlot(mids, 200, 1), null);
  assert.equal(dropSlot(mids, 400, 1), null);
  assert.equal(dropSlot(mids, 900, 1), 4);
});

test('dragging near an edge scrolls, faster closer to the edge, never inside the list', () => {
  assert.equal(edgeScrollStep(300, 100, 700), 0);
  assert.ok(edgeScrollStep(140, 100, 700) < 0);
  assert.ok(edgeScrollStep(101, 100, 700) < edgeScrollStep(140, 100, 700));
  assert.ok(edgeScrollStep(690, 100, 700) > 0);
  assert.equal(edgeScrollStep(20, 100, 700), -18, 'above the list (section head) scrolls up at full speed');
});

test('menu moves step one place and stop at the ends', () => {
  const order = ['work', 'dash', 'test'];
  assert.deepEqual(shiftProject(order, 'dash', -1), ['dash', 'work', 'test']);
  assert.deepEqual(shiftProject(order, 'dash', 1), ['work', 'test', 'dash']);
  assert.deepEqual(shiftProject(order, 'work', -1), order);
  assert.deepEqual(shiftProject(order, 'test', 1), order);
});
