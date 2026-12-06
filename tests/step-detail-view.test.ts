import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandLine, stepView } from '../packages/workbench/src/lib-step-detail.ts';
import type { Step } from '../packages/workbench/src/lib-steps.ts';

const step = (value: Partial<Step>): Step => ({ id: 's', kind: 'tool', verb: '', target: '', status: 'ok', files: [], ...value });

test('a shell given a script shows only the script; other programs show their arguments', () => {
  assert.equal(commandLine('C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'npm run build:workbench']),
    'npm run build:workbench');
  assert.equal(commandLine('C:\\Program Files\\nodejs\\node.exe', ['--test', 'tests/a b.ts']), 'node --test "tests/a b.ts"');
});

test('a command shows `$ command` and its process output', () => {
  const view = stepView(step({ kind: 'command', action: 'command_start', toolName: 'commands_exec',
    input: { executable: 'git', args: ['status', '-sb'] }, output: 'clean\r\n\n' }));
  assert.deepEqual(view, { kind: 'command', script: 'git status -sb', output: 'clean' });
  const native = stepView(step({ kind: 'command', action: 'command_start', toolName: 'Bash',
    input: { command: 'ls', description: 'List files' }, result: 'a\nb' }));
  assert.deepEqual(native, { kind: 'command', script: 'ls', output: 'a\nb' });
});

test('an applied replacement shows its changed lines with context, and a new file is all additions', () => {
  const view = stepView(step({ kind: 'change', action: 'changes_apply', toolName: 'changes_apply', input: { files: [
    { path: 'a.css', replacements: [{ old_text: 'x {\r\n  color: red;\r\n}', new_text: 'x {\r\n  color: blue;\r\n}' }] },
    { path: 'new.ts', expected_hash: null, content: 'one\ntwo\n' },
  ] } }));
  assert.equal(view?.kind, 'diff');
  if (view?.kind !== 'diff') return;
  assert.deepEqual(view.files[0].hunks[0].map(line => line.op + line.text),
    [' x {', '-  color: red;', '+  color: blue;', ' }']);
  assert.deepEqual(view.files[1].hunks[0].map(line => line.op + line.text), ['+one', '+two']);
});

test('search matches are grouped by file with line numbers; reads keep their starting line', () => {
  const search = stepView(step({ kind: 'search', toolName: 'files_search', input: { query: 'needle', path: 'src' },
    result: JSON.stringify({ data: { matches: [{ path: 'a.ts', line: 3, text: 'needle()' }, { path: 'a.ts', line: 9, text: 'x' }, { path: 'b.ts', line: 1, text: 'y' }] } }) }));
  assert.deepEqual(search, { kind: 'search', query: 'needle', scope: 'src', groups: [
    { path: 'a.ts', lines: [{ line: 3, text: 'needle()' }, { line: 9, text: 'x' }] },
    { path: 'b.ts', lines: [{ line: 1, text: 'y' }] }] });
  const read = stepView(step({ kind: 'read', toolName: 'files_read', input: { paths: ['a.ts'] },
    result: { data: { files: [{ path: 'a.ts', content: 'l40\nl41', range: { start_line: 40 } }] } } }));
  assert.deepEqual(read, { kind: 'read', files: [{ path: 'a.ts', start: 40, text: 'l40\nl41', truncated: false }] });
});

test('calls without a readable form keep only their raw exchange', () => {
  assert.equal(stepView(step({ kind: 'browser', toolName: 'browser_action', input: { action: 'click' } })), null);
  assert.equal(stepView(step({ kind: 'read', toolName: 'files_read', result: 'not json' })), null);
});
