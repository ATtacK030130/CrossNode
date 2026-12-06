import {test} from 'node:test';
import assert from 'node:assert/strict';
import {changeDiffLines, changePathParts, pendingRestoreIntent} from '../packages/workbench/src/lib-changes-card.ts';

test('diff line numbers follow hunks and preserve added content starting with header characters', () => {
  const lines = changeDiffLines('--- a/file.ts\n+++ b/file.ts\n@@ -5,2 +7,3 @@\n unchanged\n-old\n+++new\n+last\n\\ No newline at end of file\n');
  assert.deepEqual(lines.map(line => [line.kind, line.before, line.after]), [
    ['file', null, null], ['file', null, null], ['hunk', null, null], ['context', 5, 7],
    ['del', 6, null], ['add', null, 8], ['add', null, 9], ['meta', null, null],
  ]);
  assert.equal(lines[5].text, '+++new');
});

test('edit fragments and patch content without a hunk never invent file line positions', () => {
  for (const lines of [changeDiffLines('-before\n+after'), changeDiffLines('@@ -10 +20 @@\n-before\n+after', true)])
    assert.ok(lines.every(line => line.before === null && line.after === null));
});

test('multiple file patches restart their hunk state and path labels preserve Windows names', () => {
  const lines = changeDiffLines('@@ -2 +3 @@\n+a\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -40 +50 @@\n-b');
  assert.equal(lines[3].kind, 'file');
  assert.equal(lines.at(-1)?.before, 40);
  assert.deepEqual(changePathParts('src\\页面\\index.tsx'), {directory: 'src\\页面\\', name: 'index.tsx'});
  assert.deepEqual(changePathParts('README.md'), {directory: '', name: 'README.md'});
});

test('adjacent unified patches without separators end each hunk before reading the next file headers', () => {
  const lines = changeDiffLines('--- a/one\n+++ b/one\n@@ -2 +4 @@\n---old content\n+++new content\n\\ No newline at end of file\n--- a/two\n+++ b/two\n@@ -8,0 +9,2 @@\n+one\n+two\n--- a/three\n+++ b/three\n@@ -1,1 +0,0 @@\n-gone');
  assert.deepEqual(lines.filter(line => line.kind === 'file').map(line => line.text), [
    '--- a/one', '+++ b/one', '--- a/two', '+++ b/two', '--- a/three', '+++ b/three',
  ]);
  assert.deepEqual(lines.filter(line => line.kind === 'add' || line.kind === 'del').map(line => [line.kind, line.before, line.after]), [
    ['del', 2, null], ['add', null, 4], ['add', null, 9], ['add', null, 10], ['del', 1, null],
  ]);
});

test('reopening restore finds only the original project and operation intent', () => {
  const item = (projectId: string, operationId: string, tool = 'changes_restore') => ({method: 'tools.invoke', params: {project_id: projectId, request: {tool, arguments: {operation_id: operationId, idempotency_key: 'original-key'}}}});
  const original = item('project-a', 'write-a');
  const records = [item('project-b', 'write-a'), item('project-a', 'write-b'), item('project-a', 'write-a', 'changes_apply'), original];
  assert.equal(pendingRestoreIntent(records, 'project-a', 'write-a'), original);
  assert.equal(pendingRestoreIntent(records.slice(0, -1), 'project-a', 'write-a'), undefined);
});
