import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ambiguousNames,
  commandHead,
  conciseStep,
  objectText,
  splitStatements,
  summarizeCommand,
} from '../packages/workbench/src/lib-step-presentation.ts';
import type { Step } from '../packages/workbench/src/lib-steps.ts';

const step = (partial: Partial<Step>): Step => ({ id: 's', kind: 'read', verb: 'Read', target: '', status: 'ok', files: [], ...partial });

test('statements split at separators outside quotes only', () => {
  assert.deepEqual(splitStatements(`a; b | c && d || e\nf`), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(splitStatements(`echo "x; y | z"; git status`), ['echo "x; y | z"', 'git status']);
  assert.deepEqual(splitStatements(`Write-Host 'a;b'; npm test 2>&1`), ["Write-Host 'a;b'", 'npm test 2>&1']);
});

test('command heads keep the word that says what the program does', () => {
  assert.equal(commandHead('npm run build:workbench 2>&1'), 'npm run build:workbench');
  assert.equal(commandHead('git status --short -- src'), 'git status');
  assert.equal(commandHead('"C:\\Program Files\\nodejs\\node.exe" tmp/build.ts'), 'node build.ts');
  assert.equal(commandHead('& "C:\\Tools\\rg.exe" -n StepGroup src'), 'rg');
  assert.equal(commandHead('node --test --test-concurrency=4 @files'), 'node --test');
  assert.equal(commandHead('python -m pytest -q'), 'python -m pytest');
  assert.equal(commandHead('$files = Get-ChildItem tests -Filter *.ts'), 'Get-ChildItem');
  assert.equal(commandHead('"css: " + [bool](Select-String -Path a.css -Pattern x)'), 'Select-String');
  assert.equal(commandHead('if($LASTEXITCODE -ne 0){ exit $LASTEXITCODE }'), '');
  assert.equal(commandHead('Select-Object -Last 30'), '');
  assert.equal(commandHead('FOO=1 npx tsc -p tsconfig.json'), 'npx tsc');
  assert.equal(commandHead("$b='.scratch/steps/before'"), '', 'a quoted value is not a program');
  assert.equal(commandHead('X=1'), '');
});

test('short commands stay as typed; scripts become the programs they run, real work first', () => {
  assert.equal(summarizeCommand('git status --short -- packages/workbench/src'), 'git status --short -- packages/workbench/src');
  assert.equal(
    summarizeCommand('npm run check 2>&1 | Select-Object -Last 30; $c=$LASTEXITCODE; "CHECK_EXIT=$c"; if($c -ne 0){ exit $c }; npm run build:workbench 2>&1 | Select-Object -Last 20'),
    'npm run check, npm run build:workbench',
  );
  assert.equal(
    summarizeCommand("$b='.scratch/x'; New-Item -ItemType Directory -Force $b | Out-Null; foreach($f in 'a','b'){ Copy-Item \"src/$f\" $b }; Get-ChildItem $b; node tmp/build.ts; if($LASTEXITCODE -ne 0){ exit 1 }; node tmp/shot.ts before"),
    'node build.ts, node shot.ts +3',
  );
  assert.equal(
    summarizeCommand('"css step-path-dir: " + [bool](Select-String -Path dist/workbench/app.css -Pattern \'step-path-dir\' -SimpleMatch -Quiet); $js = Get-ChildItem dist/workbench -Recurse -Filter *.js | Where-Object { $_ }'),
    'Select-String, Get-ChildItem',
  );
  const opaque = '$x = 1; $y = 2; "' + 'a'.repeat(120) + '"';
  assert.ok(summarizeCommand(opaque).length <= 72, 'an unrecognisable script is clipped, never a full-width row');
});

test('concise rows use short past-tense verbs, file names, and stay silent on success', () => {
  const read = conciseStep(step({ toolName: 'files_read', files: ['packages/workbench/src/ui-steps.tsx', 'a/b.ts', 'c.md', 'd.md'] }))!;
  assert.equal(read.verb, 'Read');
  assert.equal(objectText(read.object), 'ui-steps.tsx, b.ts, c.md +1');
  assert.equal(read.status, undefined);
  assert.match(read.full, /packages\/workbench\/src\/ui-steps\.tsx/, 'the tooltip keeps full paths');
  const running = conciseStep(step({ toolName: 'files_read', status: 'running', files: ['x.ts'] }))!;
  assert.equal(running.verb, 'Reading');
  const listed = conciseStep(step({ toolName: 'files_list', target: 'rebuild/docs' }))!;
  assert.equal(`${listed.verb} ${objectText(listed.object)}`, 'Listed rebuild/docs');
  const search = conciseStep(step({ kind: 'search', toolName: 'files_search', input: { query: 'StepGroup', path: 'packages/workbench/src' } }))!;
  assert.equal(`${search.verb} ${objectText(search.object)}`, 'Searched "StepGroup" in src');
  const ok = conciseStep(step({ kind: 'command', action: 'command_start', toolName: 'commands_exec', detail: 'Exit code 0', input: { executable: 'npm', args: ['run', 'check'] } }))!;
  assert.equal(`${ok.verb} ${objectText(ok.object)}`, 'Ran npm run check');
  assert.equal(ok.status, undefined, 'exit code 0 is not shown');
  const described = conciseStep(step({ kind: 'command', action: 'command_start', toolName: 'Bash', input: { command: 'npm test', description: '运行单元测试' } }))!;
  assert.equal(objectText(described.object), '运行单元测试', 'agent-written descriptions keep their language');
  assert.equal(described.verb, '', 'a description is already a sentence; no "Ran" in front of it');
});

test('failures keep a short cause on the row; success stays silent', () => {
  const failed = conciseStep(step({
    kind: 'command', action: 'command_start', toolName: 'commands_exec', status: 'failed', detail: 'Exit code 1',
    failure: { category: 'command_failed', label: 'Command failed', reason: 'Exit code 1 · Build failed: 3 errors' } as Step['failure'],
    input: { executable: 'npm', args: ['run', 'build'] },
  }))!;
  assert.equal(failed.status, 'Exit 1 · Build failed: 3 errors');
  assert.match(failed.full, /Command failed/, 'the tooltip keeps the full label');
  const denied = conciseStep(step({ status: 'failed', toolName: 'files_read', files: ['x'], failure: { category: 'permission_denied', label: 'Permission denied', reason: 'outside' } as Step['failure'] }))!;
  assert.equal(denied.status, 'Permission denied · outside');
  assert.equal(conciseStep(step({ status: 'waiting', toolName: 'changes_apply', kind: 'change', files: ['a.ts'] }))!.status, 'Pending');
  const browser = conciseStep(step({ kind: 'browser', toolName: 'browser_action', status: 'failed', detail: 'Page changed; action not performed.', input: { action: 'click', selector: 'button' } }))!;
  assert.equal(`${browser.verb} ${objectText(browser.object)} · ${browser.status}`, 'Clicked button · Failed · Page changed; action not performed.');
  const exitOnly = conciseStep(step({ kind: 'command', action: 'command_start', toolName: 'commands_exec', status: 'failed', detail: 'Exit code 2', input: { executable: 'tsc' } }))!;
  assert.equal(exitOnly.status, 'Exit 2');
  assert.equal(conciseStep(step({ kind: 'thinking', verb: 'Thinking' })), null);
});

test('same-named files in one group keep their folder', () => {
  const steps = [step({ files: ['packages/workbench/README.md'] }), step({ files: ['README.md', 'docs/a.md'] })];
  const ambiguous = ambiguousNames(steps);
  assert.deepEqual([...ambiguous], ['README.md']);
  assert.equal(objectText(conciseStep(steps[0], ambiguous)!.object), 'workbench/README.md');
  assert.equal(objectText(conciseStep(steps[1], ambiguous)!.object), 'README.md, a.md');
});

test('unexecuted create/write failures use imperative verbs instead of past-tense Edited/Wrote', () => {
  const conflictCreate = conciseStep(step({
    kind: 'change',
    toolName: 'changes_apply',
    status: 'failed',
    files: ['初音未来.html'],
    input: { files: [{ path: '初音未来.html', expected_hash: null, content: 'hi' }] },
    failure: { category: 'file_conflict', label: 'Already exists', reason: 'Not written (create-only)', notExecuted: true },
  }))!;
  assert.equal(conflictCreate.verb, 'Create');
  assert.equal(objectText(conflictCreate.object), '初音未来.html');
  assert.equal(conflictCreate.status, 'Already exists · Not written (create-only)');

  const routedWrite = conciseStep(step({
    kind: 'change',
    toolName: 'write_file',
    status: 'failed',
    files: ['D:\\PythonCode\\Agent\\测试\\初音未来.html'],
    failure: { category: 'tool_routed', label: 'Blocked by Crossnode', reason: 'Use changes_apply', notExecuted: true },
  }))!;
  assert.equal(routedWrite.verb, 'Write');
  assert.equal(objectText(routedWrite.object), '初音未来.html');
  assert.equal(routedWrite.status, 'Blocked by Crossnode · Use changes_apply');

  const okOverwrite = conciseStep(step({
    kind: 'change',
    toolName: 'changes_apply',
    status: 'ok',
    files: ['初音未来.html'],
    input: { files: [{ path: '初音未来.html', overwrite: true, content: 'hi' }] },
  }))!;
  assert.equal(okOverwrite.verb, 'Wrote');
  assert.equal(conciseStep(step({
    kind: 'change', toolName: 'changes_apply', status: 'failed', files: ['race.txt'],
    input: { files: [{ path: 'race.txt', expected_hash: null, content: 'hi' }] },
  }))?.verb, 'Create');
});
