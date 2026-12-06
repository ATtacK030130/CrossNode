import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLineStats } from '../packages/p0-host/src/files.ts';

test('diff stats count added, removed and ++/-- content without counting file headers', () => {
  const diff = [
    '--- a/example.ts',
    '+++ b/example.ts',
    '@@ -1,2 +1,2 @@',
    '-old value',
    '+++content starts with two pluses',
    '+new value',
    '---content starts with two minuses',
  ].join('\n');
  assert.deepEqual(diffLineStats(diff), { additions: 2, deletions: 2 });
});

test('diff stats treat a new file as additions only', () => {
  const diff = [
    '--- /dev/null',
    '+++ b/new.ts',
    '@@ -0,0 +1,2 @@',
    '+first',
    '+second',
  ].join('\n');
  assert.deepEqual(diffLineStats(diff), { additions: 2, deletions: 0 });
});
