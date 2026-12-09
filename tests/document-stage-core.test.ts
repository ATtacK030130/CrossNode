import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDocumentEditSummary,
  clampUnit,
  classifyStageFile,
  clearStageAnnotationDraft,
  formatTimecode,
  hasMeaningfulDocumentEdit,
  loadStageAnnotationDraft,
  projectMediaUrl,
  saveStageAnnotationDraft,
  serializeAnnotationsBlock,
  threeWayMerge,
  type MediaAnnotation,
} from '../packages/workbench/src/lib-document-stage.ts';

test('classifyStageFile distinguishes markdown, code, image, video, audio, and unsupported', () => {
  assert.equal(classifyStageFile('docs/PLAN.md'), 'markdown');
  assert.equal(classifyStageFile('notes/spec.MDX'), 'markdown');
  assert.equal(classifyStageFile('packages/workbench/src/app.tsx'), 'code');
  assert.equal(classifyStageFile('assets/hero.png'), 'image');
  assert.equal(classifyStageFile('clips/demo.MP4'), 'video');
  assert.equal(classifyStageFile('audio/voice.wav'), 'audio');
  assert.equal(classifyStageFile('bin/archive.zip'), 'unsupported');
  assert.equal(classifyStageFile('Makefile', 'text'), 'code');
});

test('projectMediaUrl encodes project_id, path, and optional workspace_id', () => {
  assert.equal(
    projectMediaUrl('proj-1', 'assets/hero image.png'),
    '/api/v1/project-media?project_id=proj-1&path=assets%2Fhero+image.png',
  );
  assert.equal(
    projectMediaUrl('proj-1', 'clips/a.mp4', 'wt-2'),
    '/api/v1/project-media?project_id=proj-1&path=clips%2Fa.mp4&workspace_id=wt-2',
  );
});

test('threeWayMerge auto-merges non-overlapping user and AI edits cleanly', () => {
  const base = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'].join('\n') + '\n';
  const mine = ['line 1 (user)', 'line 2', 'line 3', 'line 4', 'line 5'].join('\n') + '\n';
  const theirs = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5 (ai)'].join('\n') + '\n';
  const merged = threeWayMerge(base, mine, theirs);
  assert.equal(merged.hasConflicts, false);
  assert.equal(merged.conflictCount, 0);
  assert.equal(
    merged.text,
    ['line 1 (user)', 'line 2', 'line 3', 'line 4', 'line 5 (ai)'].join('\n') + '\n',
  );
});

test('threeWayMerge detects identical concurrent edits without conflict and flags true conflicts', () => {
  const base = 'alpha\nbeta\ngamma\n';
  const same = 'alpha\nbeta-updated\ngamma\n';
  const identical = threeWayMerge(base, same, same);
  assert.equal(identical.hasConflicts, false);
  assert.equal(identical.text, same);

  const mine = 'alpha\nbeta-user\ngamma\n';
  const theirs = 'alpha\nbeta-ai\ngamma\n';
  const conflicted = threeWayMerge(base, mine, theirs);
  assert.equal(conflicted.hasConflicts, true);
  assert.equal(conflicted.conflictCount, 1);
  assert.match(conflicted.text, /<<<<<<< 我的修改[\s\S]*beta-user[\s\S]*=======[\s\S]*beta-ai[\s\S]*>>>>>>> AI 修改/);
});

test('buildDocumentEditSummary returns null when untouched and summarizes additions/deletions when edited', () => {
  assert.equal(hasMeaningfulDocumentEdit('abc', 'abc'), false);
  assert.equal(buildDocumentEditSummary('docs/a.md', 'abc\n', 'abc\n'), null);
  const summary = buildDocumentEditSummary('docs/a.md', 'hello\nworld\n', 'hello\ncrossnode\nextra\n');
  assert.ok(summary);
  assert.equal(summary.additions, 2);
  assert.equal(summary.deletions, 1);
  assert.match(summary.promptBlock, /用户在编辑器中修改了 docs\/a\.md（\+2 −1）/);
  assert.match(summary.promptBlock, /```diff/);
});

test('formatTimecode and serializeAnnotationsBlock emit PLAN §4.4 markup with normalized coordinates', () => {
  assert.equal(formatTimecode(0), '00:00:00.0');
  assert.equal(formatTimecode(83.44), '00:01:23.4');
  assert.equal(clampUnit(1.5), 1);
  assert.equal(clampUnit(-0.2), 0);

  const items: MediaAnnotation[] = [
    { id: 'a1', kind: 'rect', number: 1, x: 0.123, y: 0.3, w: 0.2, h: 0.1, note: '这里颜色太暗' },
    { id: 'a2', kind: 'pin', number: 2, x: 0.5, y: 0.6, timeSeconds: 83.4, note: '这一帧人物穿模' },
    { id: 'a3', kind: 'arrow', number: 3, x1: 0.1, y1: 0.2, x2: 0.4, y2: 0.5, note: '指向按钮' },
  ];
  const xml = serializeAnnotationsBlock('assets/hero.png', items);
  assert.equal(
    xml,
    [
      '<crossnode_annotations file="assets/hero.png">',
      '1. [框选 x=0.12 y=0.30 w=0.20 h=0.10] 这里颜色太暗',
      '2. [00:01:23.4] [标注点 x=0.50 y=0.60] 这一帧人物穿模',
      '3. [箭头 x1=0.10 y1=0.20 → x2=0.40 y2=0.50] 指向按钮',
      '</crossnode_annotations>',
    ].join('\n'),
  );
});

test('stage annotation draft persistence round-trips and clears cleanly in localStorage', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
    removeItem: (k: string) => { backing.delete(k); },
    clear: () => backing.clear(),
    key: (i: number) => [...backing.keys()][i] ?? null,
    get length() { return backing.size; },
  };
  (globalThis as unknown as { localStorage?: Storage }).localStorage = mockStorage as Storage;
  try {
    const sample: MediaAnnotation[] = [
      { id: 'p1', kind: 'pin', number: 1, x: 0.4, y: 0.5, note: '检查对比度' },
    ];
    saveStageAnnotationDraft('chat-1', 'assets/a.png', sample);
    assert.deepEqual(loadStageAnnotationDraft('chat-1', 'assets/a.png'), sample);
    clearStageAnnotationDraft('chat-1', 'assets/a.png');
    assert.deepEqual(loadStageAnnotationDraft('chat-1', 'assets/a.png'), []);
  } finally {
    delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
  }
});
