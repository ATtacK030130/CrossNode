import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeSelectionToolbar } from '../packages/workbench/src/lib-selection-toolbar.ts';

const view = { top: 60, bottom: 700, left: 200, right: 1000 };
const size = { width: 250, height: 38 };
const lines = (top: number, bottom: number, right = 600) => ({
  top,
  last: { top: bottom - 20, bottom, left: 220, right },
});

test('the toolbar sits under the last selected line, inside the log', () => {
  assert.deepEqual(placeSelectionToolbar(lines(100, 300), view, size), { left: 366, top: 308, side: 'below' });
  assert.equal(placeSelectionToolbar(lines(100, 300, 230), view, size)?.left, 210);
  assert.equal(placeSelectionToolbar(lines(100, 300, 995), view, size)?.left, 740);
});

test('a selection that ends at the bottom edge opens the toolbar above its last line', () => {
  assert.deepEqual(placeSelectionToolbar(lines(600, 690), view, size), { left: 366, top: 624, side: 'above' });
});

test('during a scroll the toolbar keeps its side and rests at the edge instead of jumping', () => {
  assert.equal(placeSelectionToolbar(lines(600, 690), view, size, 'below')?.top, 662);
  assert.equal(placeSelectionToolbar(lines(40, 90), view, size, 'above')?.top, 60);
});

test('a long selection keeps the toolbar in view while its last line is further down', () => {
  assert.deepEqual(placeSelectionToolbar(lines(-500, 1500), view, size), { left: 366, top: 662, side: 'below' });
});

test('the toolbar hides only when no selected line is in view', () => {
  assert.equal(placeSelectionToolbar(lines(-200, 60), view, size), null);
  assert.equal(placeSelectionToolbar(lines(700, 900), view, size), null);
  assert.ok(placeSelectionToolbar(lines(-200, 70), view, size));
});
