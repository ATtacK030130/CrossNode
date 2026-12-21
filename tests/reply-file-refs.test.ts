import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createFixture } from '../scripts/fixture.ts';
import { Host } from '../packages/p0-host/src/host.ts';
import { Backend } from '../packages/coordinator/src/backend.ts';
import { Files } from '../packages/p0-host/src/files.ts';
import {
  invalidateProjectIndex,
  listProjectDirectory,
  LOCATE_BATCH_MAX_NAMES,
  locateProjectFile,
  locateProjectFiles,
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_TEXT_MAX_BYTES,
  previewProjectFile,
  PROJECT_INDEX_TTL_MS,
  projectIndexCacheStats,
} from '../packages/coordinator/src/file-preview-read.ts';
import { externalCapabilities, openProjectFileExternally, opensAsProgram } from '../packages/coordinator/src/file-open-external.ts';
import {
  bareFileRefFromCode,
  fileKind,
  fileName,
  fileRefFromCode,
  fileRefFromHref,
  resolveFrom,
  splitProseFileNames,
  truncatePreviewText,
} from '../packages/workbench/src/lib-file-refs.ts';
import { parseInline, parseMarkdown, parseMarkdownIncremental } from '../packages/workbench/src/lib-markdown.ts';
import {
  canonicalFileUrlKey,
  fileNameFromFileUrl,
  isBrowserPreviewFilePath,
  matchesActiveProjectFileTab,
  matchesPendingProjectFileOpen,
  normalizeProjectFileInput,
  previewPathnameToRelativePath,
} from '../packages/workbench/src/lib-file-browser-preview.ts';
import {
  buildHighlightLineStates,
  highlight,
  HIGHLIGHT_BLOCK_MAX_CHARS,
  HIGHLIGHT_MAX_LINE_LENGTH,
  highlightLinesWindow,
  highlightSafe,
  splitTokenLines,
} from '../packages/workbench/src/lib-highlight.ts';
import {
  buildLineOffsets,
  lineIndexAtOffset,
  shouldVirtualizeCode,
  visibleLineWindow,
} from '../packages/workbench/src/lib-code-virtual.ts';

test('inline code becomes a file reference only when it looks like a project path', () => {
  assert.deepEqual(fileRefFromCode('docs/CCD_ALIGNMENT_20261118.md'), { path: 'docs/CCD_ALIGNMENT_20261118.md' });
  assert.deepEqual(fileRefFromCode('src/app.tsx:12'), { path: 'src/app.tsx', line: 12 });
  assert.deepEqual(fileRefFromCode('src/app.tsx:30-12'), { path: 'src/app.tsx', line: 12, endLine: 30 });
  assert.deepEqual(fileRefFromCode('src/app.tsx:12:5'), { path: 'src/app.tsx', line: 12 });
  assert.deepEqual(fileRefFromCode('D:\\repo\\docs\\a.md'), { path: 'D:\\repo\\docs\\a.md' });
  assert.deepEqual(fileRefFromCode('packages\\workbench\\src\\ui-markdown.tsx'), { path: 'packages\\workbench\\src\\ui-markdown.tsx' });
  assert.deepEqual(fileRefFromCode('文档/说明.md'), { path: '文档/说明.md' });
  for (const text of ['package.json', 'npm test', 'a.b', '/etc', 'https://example.com/a.js', 'src/', 'x / y.z w', 'conversations.rewind'])
    assert.equal(fileRefFromCode(text), null, text);
});

test('Markdown link targets resolve file URLs, line suffixes and line anchors', () => {
  assert.deepEqual(fileRefFromHref('docs/a.md'), { path: 'docs/a.md' });
  assert.deepEqual(fileRefFromHref('src/a.ts:42'), { path: 'src/a.ts', line: 42 });
  assert.deepEqual(fileRefFromHref('src/a.ts#L3-L9'), { path: 'src/a.ts', line: 3, endLine: 9 });
  assert.deepEqual(fileRefFromHref('file:///D:/repo/My%20Doc.md'), { path: 'D:/repo/My Doc.md' });
  assert.deepEqual(fileRefFromHref('docs/a.md#usage'), { path: 'docs/a.md' });
  for (const href of ['#section', 'javascript:alert(1)', 'ftp://example.com/a.txt', 'mailto:a@b.c', ''])
    assert.equal(fileRefFromHref(href), null, href);
  assert.deepEqual(resolveFrom('docs/guide', { path: '../img/a.png' }), { path: 'docs/img/a.png' });
  assert.deepEqual(resolveFrom('docs', { path: 'packages/a.ts', line: 2 }), { path: 'packages/a.ts', line: 2 });
  assert.deepEqual(resolveFrom('', { path: '../outside.md' }), { path: '../outside.md' });
});

test('Codex citations use the Markdown file link path and a literal filename label', () => {
  const output = 'D:/repo/交付/产品 Q_断裂分析与改善方案.pptx';
  const citation = `:codex-file-citation{path="${output}" purpose="output"}`;
  const first = { t: 'link', href: output, c: [{ t: 'text', v: '产品 Q_断裂分析与改善方案.pptx' }] };
  assert.deepEqual(parseInline(citation), [first]);
  assert.deepEqual(parseInline(`见${citation}，:codex-file-citation{purpose="source" path="src/app.ts:3-9"}。`), [
    { t: 'text', v: '见' }, first, { t: 'text', v: '，' },
    { t: 'link', href: 'src/app.ts:3-9', c: [{ t: 'text', v: 'app.ts:3-9' }] },
    { t: 'text', v: '。' },
  ]);

  for (const [input, expected] of [
    ['D:\\new\\tests\\中文.docx', 'D:\\new\\tests\\中文.docx'],
    ['\\\\nas\\资料\\笔记.md', '\\\\nas\\资料\\笔记.md'],
    ["D:\\tmp\\'draft'.md", "D:\\tmp\\'draft'.md"],
    ['D:\\\\new\\\\tests\\\\中文.docx', 'D:\\new\\tests\\中文.docx'],
    ['output/版本 #2 (a) %20_**原稿**.pptx', 'output/版本 #2 (a) %20_**原稿**.pptx'],
    ['file:///D:/My%20Doc.md', 'D:/My Doc.md'],
  ]) {
    const [link] = parseInline(`:codex-file-citation{path="${input}"}`);
    assert.ok(link.t === 'link', input);
    assert.deepEqual(fileRefFromHref(link.href), { path: expected });
    assert.deepEqual(link.c, [{ t: 'text', v: fileName(expected) }]);
  }
});

test('Codex file citations respect code examples, incomplete streams and non-file targets', () => {
  const citation = ':codex-file-citation{path="out/报告.pptx" purpose="output"}';
  assert.deepEqual(parseInline('`' + citation + '`'), [{ t: 'code', v: citation }]);
  assert.deepEqual(parseMarkdown('~~~text\n' + citation + '\n~~~'), [
    { t: 'code', lang: 'text', text: citation, open: false },
  ]);
  assert.deepEqual(parseInline('\\' + citation), [{ t: 'text', v: citation }]);
  for (const text of [
    ':codex-file-citation{purpose="output"}',
    ':codex-file-citation{path=""}',
    ':codex-file-citation{path="https://example.org/doc.pdf"}',
    ':codex-file-citation{path="javascript:alert(1)"}',
  ]) {
    assert.deepEqual(parseInline(text), [{ t: 'text', v: text }]);
  }

  const prefix = '已生成。\n\n';
  const partial = parseMarkdownIncremental(null, prefix + citation.slice(0, -1));
  assert.deepEqual(partial.blocks[1], { t: 'para', c: [{ t: 'text', v: citation.slice(0, -1) }] });
  const complete = parseMarkdownIncremental(partial, prefix + citation);
  assert.deepEqual(complete.blocks, parseMarkdown(prefix + '[报告.pptx](out/报告.pptx)'));
});

async function project(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-reply-files-'));
  const root = path.join(directory, 'project');
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { files: await Files.open(root), root, directory };
}

test('files.preview reads project files by relative, absolute or file URL path', async (t) => {
  const { files, root, directory } = await project(t);
  await fs.writeFile(path.join(root, 'docs', 'a.md'), '# Title\n');
  await fs.writeFile(path.join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await fs.writeFile(path.join(root, 'page.html'), '<p>x</p>');
  await fs.writeFile(path.join(root, 'blob.bin'), Buffer.from([0, 1, 2]));
  await fs.writeFile(path.join(directory, 'outside.md'), 'secret');

  for (const input of ['docs/a.md', './docs/a.md', 'docs\\a.md', path.join(root, 'docs', 'a.md'), pathToFileURL(path.join(root, 'docs', 'a.md')).href]) {
    const preview = await previewProjectFile(files, input);
    assert.equal(preview.kind, 'text', input);
    assert.match(preview.sha256 ?? '', /^sha256:[a-f0-9]{64}$/, input);
    const { sha256: _sha256, ...rest } = preview;
    assert.deepEqual(rest, { kind: 'text', path: 'docs/a.md', bytes: 8, content: '# Title\n' }, input);
  }
  const image = await previewProjectFile(files, 'pic.png');
  assert.equal(image.kind, 'image');
  assert.ok(image.kind === 'image' && image.data_url === 'data:image/png;base64,iVBORw==');
  const web = await previewProjectFile(files, 'page.html');
  assert.ok(web.kind === 'web' && web.file_url === pathToFileURL(path.join(root, 'page.html')).href);
  assert.deepEqual(await previewProjectFile(files, 'blob.bin'), { kind: 'unsupported', path: 'blob.bin', bytes: 3, reason: 'binary' });

  const realOutside = await fs.realpath(path.join(directory, 'outside.md'));
  for (const outsideInput of [path.join(directory, 'outside.md'), '../outside.md', pathToFileURL(path.join(directory, 'outside.md')).href]) {
    const outsidePreview = await previewProjectFile(files, outsideInput);
    assert.equal(outsidePreview.kind, 'text', outsideInput);
    assert.match(outsidePreview.sha256 ?? '', /^sha256:[a-f0-9]{64}$/, outsideInput);
    const { sha256: _sha256, ...rest } = outsidePreview;
    assert.deepEqual(
      rest,
      { kind: 'text', path: realOutside, bytes: 6, content: 'secret', external: true },
      outsideInput,
    );
  }
  await assert.rejects(previewProjectFile(files, 'docs/missing.md'), { code: 'NOT_FOUND' });
  await assert.rejects(previewProjectFile(files, root), { code: 'PATH_UNSUPPORTED' });
});

test('files.preview aligns with CCD 10 MiB text/image limits while keeping P0 Files 2 MiB limit', async (t) => {
  const { files, root } = await project(t);
  const threeMiB = 3 * 1024 * 1024;
  const overLimit = PREVIEW_TEXT_MAX_BYTES + 1;
  await fs.writeFile(path.join(root, 'bundle.mjs'), 'a'.repeat(threeMiB));
  await fs.writeFile(path.join(root, 'huge.mjs'), 'b'.repeat(overLimit));
  await fs.writeFile(path.join(root, 'large.png'), Buffer.alloc(threeMiB, 0x42));
  await fs.writeFile(path.join(root, 'huge.png'), Buffer.alloc(PREVIEW_IMAGE_MAX_BYTES + 1, 0x42));

  // P0 Agent read stays bounded to 2 MiB.
  await assert.rejects(files.read('bundle.mjs'), { code: 'OUTPUT_LIMIT' });
  // Owner preview allows up to 10 MiB text and images, matching CCD.
  const bundle = await previewProjectFile(files, 'bundle.mjs');
  assert.equal(bundle.kind, 'text');
  assert.equal(bundle.bytes, threeMiB);
  const largeImage = await previewProjectFile(files, 'large.png');
  assert.equal(largeImage.kind, 'image');
  assert.equal(largeImage.bytes, threeMiB);

  assert.deepEqual(await previewProjectFile(files, 'huge.mjs'), {
    kind: 'unsupported',
    path: 'huge.mjs',
    bytes: overLimit,
    reason: 'too_large',
    max_bytes: PREVIEW_TEXT_MAX_BYTES,
  });
  assert.deepEqual(await previewProjectFile(files, 'huge.png'), {
    kind: 'unsupported',
    path: 'huge.png',
    bytes: PREVIEW_IMAGE_MAX_BYTES + 1,
    reason: 'too_large',
    max_bytes: PREVIEW_IMAGE_MAX_BYTES,
  });
});

test('truncatePreviewText caps oversized text at line/char limits without splitting surrogate pairs', () => {
  assert.deepEqual(truncatePreviewText('hello\nworld', 10, 100), { text: 'hello\nworld', truncated: false });
  assert.deepEqual(truncatePreviewText('a\nb\nc\n', 2, 100), { text: 'a\nb', truncated: true });
  assert.deepEqual(truncatePreviewText('a\nb\n', 2, 100), { text: 'a\nb\n', truncated: false });
  assert.deepEqual(truncatePreviewText('abcdef', 100, 4), { text: 'abcd', truncated: true });
  // Emoji is a UTF-16 surrogate pair (2 code units): capping at index 2 must back off to avoid an orphan high surrogate.
  assert.deepEqual(truncatePreviewText('a😀b', 100, 2), { text: 'a', truncated: true });
});

test('opening with the default app never runs scripts, installers or shortcuts', async (t) => {
  for (const name of ['setup.exe', 'run.BAT', 'tool.ps1', 'a/b/script.js', 'x.py', 'link.lnk', 'site.url', 'Makefile', 'deploy.sh', 'x.reg', 'x.hta'])
    assert.equal(opensAsProgram(name), true, name);
  for (const name of ['docs/a.md', 'report.pdf', 'pic.png', 'data.csv', 'page.html', 'src/app.tsx', 'notes.txt'])
    assert.equal(opensAsProgram(name), false, name);

  const { files, root, directory } = await project(t);
  await fs.writeFile(path.join(root, 'tool.ps1'), 'Write-Output 1');
  await fs.writeFile(path.join(directory, 'outside.txt'), 'x');
  // Refusals happen before any process starts, so these never open a window.
  await assert.rejects(openProjectFileExternally(files, 'tool.ps1', 'default'), { code: 'PATH_UNSUPPORTED' });
  await assert.rejects(openProjectFileExternally(files, 'docs/missing.md', 'reveal'), { code: 'NOT_FOUND' });
  await assert.rejects(openProjectFileExternally(files, 'docs', 'default'), { code: 'PATH_UNSUPPORTED' });
  await assert.rejects(openProjectFileExternally(files, directory, 'default'), { code: 'PATH_UNSUPPORTED' });

  const capabilities = await externalCapabilities();
  assert.equal(capabilities.platform, process.platform);
  assert.ok(capabilities.editor === null || ['vscode', 'cursor'].includes(capabilities.editor.id));
  assert.ok(!('executable' in (capabilities.editor ?? {})), 'editor paths stay on the backend');
});

test('file chips pick a type icon from the extension', () => {
  assert.deepEqual(fileKind('src/app.tsx'), { glyph: 'code', color: '#3178c6' });
  assert.deepEqual(fileKind('types/index.d.ts'), { glyph: 'code', color: '#3178c6' });
  assert.equal(fileKind('D:\\repo\\README.MD').glyph, 'text');
  assert.equal(fileKind('docs/shot.PNG').glyph, 'image');
  assert.equal(fileKind('package.json').glyph, 'data');
  assert.equal(fileKind('web/index.html').glyph, 'markup');
  assert.equal(fileKind('build/Dockerfile').glyph, 'code');
  assert.deepEqual(fileKind('notes/todo'), { glyph: 'plain', color: '' });
  assert.deepEqual(fileKind('logs/run.log'), { glyph: 'text', color: '' });
});

test('bare file names qualify only with a known file type', () => {
  assert.deepEqual(bareFileRefFromCode('ui-file-refs.tsx'), { name: 'ui-file-refs.tsx' });
  assert.deepEqual(bareFileRefFromCode('main.rs:40-12'), { name: 'main.rs', line: 12, endLine: 40 });
  assert.deepEqual(bareFileRefFromCode('package.json'), { name: 'package.json' });
  assert.deepEqual(bareFileRefFromCode('index.d.ts'), { name: 'index.d.ts' });
  for (const text of ['a.b', 'v1.2', 'npm test', 'conversations.rewind', '.env', 'src/app.ts', 'x.unknownext', 'Makefile'])
    assert.equal(bareFileRefFromCode(text), null, text);
});

test('file names written without backticks are found in reply text', () => {
  const names = (text: string, ascii = false) =>
    splitProseFileNames(text, ascii).flatMap((part) => (typeof part === 'string' ? [] : [part.text]));
  assert.deepEqual(splitProseFileNames('Claude-Opus-5.6-前端展示-封面-16x9.jpg'), [
    { text: 'Claude-Opus-5.6-前端展示-封面-16x9.jpg', bare: { name: 'Claude-Opus-5.6-前端展示-封面-16x9.jpg' } },
  ]);
  assert.deepEqual(splitProseFileNames('See (main.rs:40-12), then README.md.'), [
    'See (',
    { text: 'main.rs:40-12', bare: { name: 'main.rs', line: 12, endLine: 40 } },
    '), then ',
    { text: 'README.md', bare: { name: 'README.md' } },
    '.',
  ]);
  assert.deepEqual(names('封面.png、说明.md，index.d.ts'), ['封面.png', '说明.md', 'index.d.ts']);
  // Touching Chinese text: the whole run is tried first, then the ASCII names inside it.
  assert.deepEqual(names('改cover.js开头'), ['改cover.js']);
  assert.deepEqual(names('改cover.js开头', true), ['cover.js']);
  assert.deepEqual(names('a.ts和b.ts', true), ['a.ts', 'b.ts']);
  assert.deepEqual(names('用app.ts跑v1.2'), ['app.ts']);
  for (const text of [
    '', 'v1.2', 'a.b', 'e.g. this', 'me.md@example.com', 'someone@mail.md', 'src/app.ts', 'D:\\测试\\a.html',
    'app.ts/x', 'app.js.unknownext', '.env', '共 1.68 MB',
  ]) assert.deepEqual(splitProseFileNames(text), text ? [text] : [], text);
  // Long unbroken text stays linear.
  const long = '文a.'.repeat(50_000), started = performance.now();
  assert.deepEqual(splitProseFileNames(long), [long]);
  assert.ok(performance.now() - started < 1000);
});

test('files.locate finds project files by name, shallowest first, skipping generated folders', async (t) => {
  const { files, root } = await project(t);
  for (const dir of ['packages/a/src', 'packages/b', 'node_modules/x', '.git', 'dist'])
    await fs.mkdir(path.join(root, dir), { recursive: true });
  for (const file of ['packages/a/src/app.tsx', 'packages/b/app.tsx', 'node_modules/x/app.tsx', '.git/app.tsx', 'dist/app.tsx', 'docs/Guide.md'])
    await fs.writeFile(path.join(root, file), 'x');
  assert.deepEqual((await locateProjectFile(files, 'app.tsx')).matches, ['packages/b/app.tsx', 'packages/a/src/app.tsx']);
  assert.deepEqual((await locateProjectFile(files, 'missing.ts')).matches, []);
  if (process.platform === 'win32' || process.platform === 'darwin')
    assert.deepEqual((await locateProjectFile(files, 'guide.md')).matches, ['docs/Guide.md']);
  await assert.rejects(locateProjectFile(files, 'docs/Guide.md'), { code: 'INVALID_REQUEST' });
  await assert.rejects(locateProjectFile(files, '..'), { code: 'INVALID_REQUEST' });
});

test('files.locate_batch resolves batches, deduplicates names, honors limit, and tolerates invalid items', async (t) => {
  const { files, root } = await project(t);
  t.after(() => invalidateProjectIndex(root));
  for (const dir of ['packages/a/src', 'packages/b', 'packages/c/deep/dir', 'node_modules/x', '.git', 'dist'])
    await fs.mkdir(path.join(root, dir), { recursive: true });
  for (const file of [
    'packages/a/src/app.tsx',
    'packages/b/app.tsx',
    'packages/c/deep/dir/app.tsx',
    'node_modules/x/app.tsx',
    '.git/app.tsx',
    'dist/app.tsx',
    'docs/Guide.md',
  ])
    await fs.writeFile(path.join(root, file), 'x');

  assert.equal(LOCATE_BATCH_MAX_NAMES, 100);
  assert.equal(PROJECT_INDEX_TTL_MS, 30_000);
  assert.deepEqual(await locateProjectFiles(files, []), { items: [], truncated: false, stale: false });
  assert.deepEqual(await locateProjectFiles(files, ['../bad', 'a/b.ts', '']), {
    items: [
      { name: '../bad', matches: [] },
      { name: 'a/b.ts', matches: [] },
      { name: '', matches: [] },
    ],
    truncated: false,
    stale: false,
  });

  const resolveSpy = t.mock.method(files, 'resolve');
  const batch = await locateProjectFiles(files, [
    'app.tsx',
    '../bad',
    'app.tsx',
    ' app.tsx ',
    'a/b.ts',
    '',
    '.',
    '..',
    'Guide.md',
    'missing.ts',
  ]);
  assert.equal(batch.stale, false);
  assert.equal(batch.truncated, false);
  assert.deepEqual(batch.items, [
    { name: 'app.tsx', matches: ['packages/b/app.tsx', 'packages/a/src/app.tsx', 'packages/c/deep/dir/app.tsx'] },
    { name: '../bad', matches: [] },
    { name: ' app.tsx ', matches: ['packages/b/app.tsx', 'packages/a/src/app.tsx', 'packages/c/deep/dir/app.tsx'] },
    { name: 'a/b.ts', matches: [] },
    { name: '', matches: [] },
    { name: '.', matches: [] },
    { name: '..', matches: [] },
    { name: 'Guide.md', matches: ['docs/Guide.md'] },
    { name: 'missing.ts', matches: [] },
  ]);
  assert.equal(resolveSpy.mock.callCount(), 4, 'duplicate raw and trimmed names must share resolution');

  resolveSpy.mock.resetCalls();
  const limitOne = await locateProjectFiles(files, ['app.tsx', 'Guide.md'], { limit: 1 });
  assert.deepEqual(limitOne.items, [
    { name: 'app.tsx', matches: ['packages/b/app.tsx'] },
    { name: 'Guide.md', matches: ['docs/Guide.md'] },
  ]);
  assert.equal(resolveSpy.mock.callCount(), 2, 'limit: 1 stops after shallowest match');

  assert.deepEqual(
    (await locateProjectFiles(files, ['app.tsx'], { limit: 0 })).items[0]?.matches,
    ['packages/b/app.tsx'],
  );
  assert.deepEqual(
    (await locateProjectFiles(files, ['app.tsx'], { limit: 99 })).items[0]?.matches,
    ['packages/b/app.tsx', 'packages/a/src/app.tsx', 'packages/c/deep/dir/app.tsx'],
  );
});

test('project index SWR serves stale hits while refreshing in background and awaits refresh on 0-hit queries', async (t) => {
  const { files, root } = await project(t);
  t.after(() => invalidateProjectIndex(root));
  await fs.writeFile(path.join(root, 'docs', 'existing.ts'), 'x');

  let clock = 1_000;
  const warm = await locateProjectFiles(files, ['existing.ts'], { now: () => clock });
  assert.equal(warm.stale, false);
  assert.deepEqual(warm.items, [{ name: 'existing.ts', matches: ['docs/existing.ts'] }]);

  await fs.writeFile(path.join(root, 'docs', 'added-later.ts'), 'y');

  clock = 1_000 + PROJECT_INDEX_TTL_MS;
  const stillFresh = await locateProjectFiles(files, ['existing.ts', 'added-later.ts'], { now: () => clock });
  assert.equal(stillFresh.stale, false);
  assert.deepEqual(stillFresh.items, [
    { name: 'existing.ts', matches: ['docs/existing.ts'] },
    { name: 'added-later.ts', matches: [] },
  ]);

  clock = 1_000 + PROJECT_INDEX_TTL_MS + 1;
  let swrNowCalls = 0;
  let markRefreshDone!: () => void;
  const refreshDone = new Promise<void>((resolve) => {
    markRefreshDone = resolve;
  });
  const swrNow = () => {
    swrNowCalls += 1;
    if (swrNowCalls >= 2) markRefreshDone();
    return clock;
  };
  const staleHit = await locateProjectFiles(files, ['existing.ts', 'Node.js', 'added-later.ts'], { now: swrNow });
  assert.equal(staleHit.stale, true);
  assert.deepEqual(staleHit.items, [
    { name: 'existing.ts', matches: ['docs/existing.ts'] },
    { name: 'Node.js', matches: [] },
    { name: 'added-later.ts', matches: [] },
  ]);
  await refreshDone;

  let afterCalls = 0;
  const afterRefresh = await locateProjectFiles(files, ['added-later.ts'], {
    now: () => {
      afterCalls += 1;
      return clock;
    },
  });
  assert.equal(afterRefresh.stale, false);
  assert.equal(afterCalls, 1, 'refreshed index should be served fresh without rescanning');
  assert.deepEqual(afterRefresh.items, [{ name: 'added-later.ts', matches: ['docs/added-later.ts'] }]);

  await fs.writeFile(path.join(root, 'docs', 'brand-new.ts'), 'z');
  clock += PROJECT_INDEX_TTL_MS + 1;
  const zeroHitBatch = await locateProjectFiles(files, ['brand-new.ts', 'nonexistent.ts'], { now: () => clock });
  assert.equal(zeroHitBatch.stale, false);
  assert.deepEqual(zeroHitBatch.items, [
    { name: 'brand-new.ts', matches: ['docs/brand-new.ts'] },
    { name: 'nonexistent.ts', matches: [] },
  ]);

  await fs.writeFile(path.join(root, 'docs', 'single-new.ts'), 's');
  clock += PROJECT_INDEX_TTL_MS + 1;
  const singleAfterTtl = await locateProjectFile(files, 'single-new.ts', { now: () => clock });
  assert.deepEqual(singleAfterTtl.matches, ['docs/single-new.ts']);
});

test('project index coalesces concurrent scans, invalidates roots, and enforces LRU eviction', async (t) => {
  invalidateProjectIndex();
  t.after(() => invalidateProjectIndex());
  assert.equal(projectIndexCacheStats().size, 0);

  const { files, root } = await project(t);
  await fs.writeFile(path.join(root, 'docs', 'a.ts'), 'a');
  await fs.writeFile(path.join(root, 'docs', 'b.ts'), 'b');

  let clock = 5_000;
  let coldNowCalls = 0;
  const coldNow = () => {
    coldNowCalls += 1;
    return clock;
  };
  const [r1, r2, r3] = await Promise.all([
    locateProjectFiles(files, ['a.ts'], { now: coldNow }),
    locateProjectFiles(files, ['b.ts'], { now: coldNow }),
    locateProjectFile(files, 'a.ts', { now: coldNow }),
  ]);
  assert.equal(coldNowCalls, 1, 'concurrent cold scans must coalesce into one single-flight scan');
  assert.deepEqual(r1.items, [{ name: 'a.ts', matches: ['docs/a.ts'] }]);
  assert.deepEqual(r2.items, [{ name: 'b.ts', matches: ['docs/b.ts'] }]);
  assert.deepEqual(r3.matches, ['docs/a.ts']);
  assert.equal(projectIndexCacheStats().size, 1);

  await fs.writeFile(path.join(root, 'docs', 'c.ts'), 'c');
  clock += PROJECT_INDEX_TTL_MS + 1;
  let staleNowCalls = 0;
  let markStaleRefreshDone!: () => void;
  const staleRefreshDone = new Promise<void>((resolve) => {
    markStaleRefreshDone = resolve;
  });
  const staleNow = () => {
    staleNowCalls += 1;
    if (staleNowCalls >= 4) markStaleRefreshDone();
    return clock;
  };
  const [s1, s2, s3] = await Promise.all([
    locateProjectFiles(files, ['a.ts'], { now: staleNow }),
    locateProjectFiles(files, ['b.ts'], { now: staleNow }),
    locateProjectFiles(files, ['a.ts', 'b.ts'], { now: staleNow }),
  ]);
  assert.equal(s1.stale, true);
  assert.equal(s2.stale, true);
  assert.equal(s3.stale, true);
  await staleRefreshDone;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(staleNowCalls, 4, 'concurrent stale SWR requests must coalesce into one refresh scan');
  assert.deepEqual(
    (await locateProjectFiles(files, ['c.ts'], { now: () => clock })).items,
    [{ name: 'c.ts', matches: ['docs/c.ts'] }],
  );

  invalidateProjectIndex(root);
  assert.equal(projectIndexCacheStats().size, 0);

  const lruDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-index-lru-'));
  t.after(() => fs.rm(lruDir, { recursive: true, force: true }));
  const opened: Array<{ root: string; files: Files }> = [];
  for (let i = 0; i < 34; i += 1) {
    const sub = path.join(lruDir, `r-${i}`);
    await fs.mkdir(sub, { recursive: true });
    await fs.writeFile(path.join(sub, 'base.ts'), 'x');
    opened.push({ root: sub, files: await Files.open(sub) });
  }
  const fixedNow = () => 100_000;
  for (let i = 0; i < 32; i += 1) {
    await locateProjectFiles(opened[i]!.files, ['base.ts'], { now: fixedNow });
  }
  assert.equal(projectIndexCacheStats().size, 32);

  // Refresh recency of root 0 so root 1 is evicted first.
  await locateProjectFiles(opened[0]!.files, ['base.ts'], { now: fixedNow });
  await fs.writeFile(path.join(opened[0]!.root, 'probe.ts'), 'p');
  await fs.writeFile(path.join(opened[1]!.root, 'probe.ts'), 'p');

  await locateProjectFiles(opened[32]!.files, ['base.ts'], { now: fixedNow });
  await locateProjectFiles(opened[33]!.files, ['base.ts'], { now: fixedNow });
  assert.equal(projectIndexCacheStats().size, 32);

  assert.deepEqual(
    (await locateProjectFiles(opened[0]!.files, ['probe.ts'], { now: fixedNow })).items,
    [{ name: 'probe.ts', matches: [] }],
    'recently accessed root should stay cached',
  );
  assert.deepEqual(
    (await locateProjectFiles(opened[1]!.files, ['probe.ts'], { now: fixedNow })).items,
    [{ name: 'probe.ts', matches: ['probe.ts'] }],
    'least-recently-used root should have been evicted and rescanned',
  );
  assert.equal(projectIndexCacheStats().size, 32);

  invalidateProjectIndex();
  assert.equal(projectIndexCacheStats().size, 0);
});

test('files.list lists root and nested directories, sorting folders first and enforcing Files policy', async (t) => {
  const { files, root, directory } = await project(t);
  await fs.mkdir(path.join(root, 'docs', 'sub'), { recursive: true });
  await fs.mkdir(path.join(root, '.git'), { recursive: true });
  await fs.mkdir(path.join(root, '.crossnode'), { recursive: true });
  await fs.writeFile(path.join(root, 'README.md'), 'hello');
  await fs.writeFile(path.join(root, '.env'), 'SECRET=1');
  await fs.writeFile(path.join(root, 'docs', 'Guide.md'), '# Guide\n');
  await fs.writeFile(path.join(root, 'docs', 'Alpha.txt'), 'a');

  const rootList = await listProjectDirectory(files, '');
  assert.equal(rootList.path, '');
  assert.equal(rootList.root, root);
  assert.equal(rootList.truncated, false);
  assert.deepEqual(rootList.entries, [
    { name: 'docs', path: 'docs', kind: 'directory' },
    { name: 'README.md', path: 'README.md', kind: 'file', bytes: 5 },
  ]);

  const byAbsRoot = await listProjectDirectory(files, root);
  assert.deepEqual(byAbsRoot, rootList);

  const docsList = await listProjectDirectory(files, 'docs');
  assert.equal(docsList.path, 'docs');
  assert.deepEqual(docsList.entries, [
    { name: 'sub', path: 'docs/sub', kind: 'directory' },
    { name: 'Alpha.txt', path: 'docs/Alpha.txt', kind: 'file', bytes: 1 },
    { name: 'Guide.md', path: 'docs/Guide.md', kind: 'file', bytes: 8 },
  ]);

  await assert.rejects(listProjectDirectory(files, path.join(directory, 'outside')), { code: 'SCOPE_DENIED' });
  await assert.rejects(listProjectDirectory(files, 'README.md'), { code: 'PATH_UNSUPPORTED' });
});

test('syntax highlighter preserves exact text and emits CCD token classes for TSX, CSS and JSON', () => {
  const tsx = [
    "import { useState } from 'react';",
    "type Provider = 'claude' | 'codex';",
    "const TIMEOUT_MS: Record<Provider, number> = { configuration: 30000 };",
    'function DeniedOr({ error }: { error: ApiError }) {',
    '  return <Notice tone="muted" detail={<span className="mono">{error.code}</span>} />;',
    '}',
  ].join('\n');
  const tsxTokens = highlight(tsx, 'tsx');
  assert.equal(tsxTokens.map((token) => token.v).join(''), tsx, 'TSX highlighting is lossless');
  assert.equal(splitTokenLines(tsxTokens).length, 6);
  const byVal = (tokens: typeof tsxTokens, value: string) => tokens.find((token) => token.v === value)?.k;
  assert.equal(byVal(tsxTokens, 'import'), 'kw');
  assert.equal(byVal(tsxTokens, "'react'"), 'str');
  assert.equal(byVal(tsxTokens, 'Provider'), 'type');
  assert.equal(byVal(tsxTokens, 'Record'), 'type');
  assert.equal(byVal(tsxTokens, 'number'), 'type');
  assert.equal(
    tsxTokens.some((token) => token.k !== 'plain' && token.v.includes('TIMEOUT_MS')),
    false,
    'ALL_CAPS constants stay plain ink like CCD',
  );
  assert.equal(byVal(tsxTokens, 'configuration'), 'prop');
  assert.equal(byVal(tsxTokens, '30000'), 'num');
  assert.equal(byVal(tsxTokens, 'DeniedOr'), 'fn');
  assert.equal(byVal(tsxTokens, 'Notice'), 'tag');
  assert.equal(byVal(tsxTokens, 'tone'), 'prop');
  assert.equal(byVal(tsxTokens, 'span'), 'tag');
  assert.equal(byVal(tsxTokens, 'className'), 'prop');

  const css = [
    '.chat-list-head:hover {',
    '  display: flex;',
    '  color: var(--ink-2);',
    '  font-size: 13px;',
    '}',
  ].join('\n');
  const cssTokens = highlight(css, 'css');
  assert.equal(cssTokens.map((token) => token.v).join(''), css, 'CSS highlighting is lossless');
  assert.equal(byVal(cssTokens, '.chat-list-head'), 'type');
  assert.equal(byVal(cssTokens, ':hover'), 'kw');
  assert.equal(byVal(cssTokens, 'display'), 'prop');
  assert.equal(byVal(cssTokens, 'flex'), 'lit');
  assert.equal(byVal(cssTokens, 'var'), 'fn');
  assert.equal(byVal(cssTokens, '--ink-2'), 'type');
  assert.equal(byVal(cssTokens, '13px'), 'num');

  const json = '{"name": "crossnode", "count": 42, "ok": true}';
  const jsonTokens = highlight(json, 'json');
  assert.equal(jsonTokens.map((token) => token.v).join(''), json, 'JSON highlighting is lossless');
  assert.equal(byVal(jsonTokens, '"name"'), 'prop');
  assert.equal(byVal(jsonTokens, '"crossnode"'), 'str');
  assert.equal(byVal(jsonTokens, '42'), 'num');
  assert.equal(byVal(jsonTokens, 'true'), 'lit');
});

test('highlightLinesWindow preserves multi-line comment context and guards minified lines', () => {
  const huge = 'const x = "' + 'a'.repeat(HIGHLIGHT_MAX_LINE_LENGTH + 200) + '";';
  const rawLines = [
    '/* start of block comment',
    '   middle line',
    '   end of comment */',
    'const ok = 1;',
    huge,
    'function afterHuge() { return true; }',
  ];
  const window = highlightLinesWindow(rawLines, 1, 6, 'js');
  assert.equal(window.length, 5);
  assert.equal(window[0].map((t) => t.v).join(''), rawLines[1]);
  assert.equal(window[0][0]?.k, 'com', 'lookback preserves multi-line block comment state');
  assert.equal(window[2].find((t) => t.v === 'const')?.k, 'kw');
  assert.deepEqual(window[3], [{ k: 'plain', v: huge }], 'oversized single line stays plain');
  assert.equal(window[4].find((t) => t.v === 'function')?.k, 'kw', 'lines after minified line stay highlighted');
  assert.equal(window[4].find((t) => t.v === 'true')?.k, 'lit');

  const safeHuge = highlightSafe('const a = 1;\n' + huge + '\nconst b = 2;', 'js');
  assert.equal(safeHuge.map((t) => t.v).join(''), 'const a = 1;\n' + huge + '\nconst b = 2;');
  assert.equal(safeHuge.find((t) => t.v === 'const')?.k, 'kw');
  const overBlock = 'const x = 1;\n'.repeat(Math.ceil(HIGHLIGHT_BLOCK_MAX_CHARS / 13) + 10);
  assert.deepEqual(highlightSafe(overBlock, 'js'), [{ k: 'plain', v: overBlock }]);
});

test('buildHighlightLineStates + highlightLinesWindow never invert colors when scrolling across docstrings, templates, or block comments', () => {
  // Reproduces scrolling past a long Python module docstring and short nested triple-quoted strings.
  const pyLines = [
    '"""',
    ...Array.from({ length: 55 }, (_, i) => `Module docstring line ${i + 1}: protocol summary`),
    'with escaped \\""" inside and trailing backslash \\\\"""',
    'from pathlib import Path  # noqa: E402',
    'CLASSES_DFER = len(CLASSES)',
    'B0_ARMS: Tuple[str, ...] = (',
    '    "A0_Base_B0",',
    ')',
    '# """ triple quotes inside a line comment must not open a string',
    'DELIM = \'"""\'',
    "'''",
    'short 3-line docstring',
    "'''",
    'def _get_device() -> torch.device:',
    '    return torch.device("cuda") if torch.cuda.is_available() else torch.device("cpu")',
  ];
  const pyFull = splitTokenLines(highlight(pyLines.join('\n'), 'py'));
  const pyStates = buildHighlightLineStates(pyLines, 'py');
  assert.ok(pyStates instanceof Uint32Array);

  for (let start = 0; start < pyLines.length; start++) {
    const end = Math.min(pyLines.length, start + 40);
    const sliced = highlightLinesWindow(pyLines, start, end, 'py', pyStates);
    assert.deepEqual(
      sliced,
      pyFull.slice(start, end),
      `Python window [${start}, ${end}) must match full-file highlight`,
    );
  }
  // Direct call without precomputed states also stays exact when starting mid-docstring.
  assert.deepEqual(highlightLinesWindow(pyLines, 20, pyLines.length, 'py'), pyFull.slice(20));
  assert.deepEqual(highlightLinesWindow(pyLines, 65, pyLines.length, 'py'), pyFull.slice(65));

  // JS/TS multi-line template literal + block comment across every scroll offset.
  const tsLines = [
    '/*',
    ...Array.from({ length: 40 }, (_, i) => ` * comment line ${i + 1}`),
    ' */',
    'const sql = `',
    '  SELECT *',
    '  FROM items',
    '`;',
    'export function run(ok: boolean) { return ok ? 1 : 0; }',
  ];
  const tsFull = splitTokenLines(highlight(tsLines.join('\n'), 'ts'));
  const tsStates = buildHighlightLineStates(tsLines, 'ts');
  assert.ok(tsStates instanceof Uint32Array);
  for (let start = 0; start < tsLines.length; start++) {
    const end = Math.min(tsLines.length, start + 25);
    assert.deepEqual(highlightLinesWindow(tsLines, start, end, 'ts', tsStates), tsFull.slice(start, end));
  }

  // CSS multi-line comment + rule block across every scroll offset.
  const cssLines = [
    '/*',
    ' * header comment',
    ' */',
    '.panel {',
    '  display: flex;',
    '  color: var(--ink);',
    '}',
  ];
  const cssFull = splitTokenLines(highlight(cssLines.join('\n'), 'css'));
  const cssStates = buildHighlightLineStates(cssLines, 'css');
  assert.ok(cssStates instanceof Uint32Array);
  for (let start = 0; start < cssLines.length; start++) {
    assert.deepEqual(
      highlightLinesWindow(cssLines, start, cssLines.length, 'css', cssStates),
      cssFull.slice(start),
    );
  }

  // HTML multi-line comment across every scroll offset.
  const htmlLines = ['<!--', '  multi-line', '  comment', '-->', '<div class="ok">hi</div>'];
  const htmlFull = splitTokenLines(highlight(htmlLines.join('\n'), 'html'));
  const htmlStates = buildHighlightLineStates(htmlLines, 'html');
  assert.ok(htmlStates instanceof Uint32Array);
  for (let start = 0; start < htmlLines.length; start++) {
    assert.deepEqual(
      highlightLinesWindow(htmlLines, start, htmlLines.length, 'html', htmlStates),
      htmlFull.slice(start),
    );
  }
});

test('code virtualizer computes bounded windows and accurate offsets for 65k-line files', () => {
  assert.equal(shouldVirtualizeCode(100, 3000), false);
  assert.equal(shouldVirtualizeCode(65_926, 3_150_000), true);

  const lines = Array.from({ length: 65_926 }, (_, i) => `const line_${i + 1} = ${i + 1};`);
  const offsets = buildLineOffsets(lines, 21, false, 80);
  assert.equal(offsets.length, lines.length + 1);
  assert.equal(offsets[lines.length], 65_926 * 21);
  assert.equal(lineIndexAtOffset(offsets, 0), 0);
  assert.equal(lineIndexAtOffset(offsets, 42_000 * 21), 42_000);
  assert.equal(lineIndexAtOffset(offsets, offsets[lines.length] + 500), 65_925);

  const win = visibleLineWindow(offsets, 42_000 * 21, 630, 20);
  assert.equal(win.start, 41_980);
  assert.equal(win.end, 42_051);
  assert.equal(win.topHeight + (win.end - win.start) * 21 + win.bottomHeight, win.totalHeight);

  // Wrapped mode uses estimated rows and respects measured overrides.
  const wrappedLines = ['short', 'x'.repeat(200), 'end'];
  const measured = new Map([[1, 84]]);
  const wrappedOffsets = buildLineOffsets(wrappedLines, 21, true, 80, measured);
  assert.deepEqual([...wrappedOffsets], [0, 21, 105, 126]);
});

test('browser preview routing and canonical project-file matching enforce document, directory and session identity', () => {
  for (const webPath of ['demo/pelican-bike.html', 'PAGE.HTM']) {
    assert.equal(isBrowserPreviewFilePath(webPath), true, webPath);
  }
  for (const nonWeb of ['docs/report.pdf', 'clip.mp4', 'demo/a.webm', 'a.mp3', 'b.wav', 'src/app.tsx', 'docs/readme.md', 'pic.png', 'demo/.html', 'Makefile', 'demo/index.html.bak']) {
    assert.equal(isBrowserPreviewFilePath(nonWeb), false, nonWeb);
  }

  // Canonical Windows file URLs normalize drive/case and percent encoding; POSIX stays case-sensitive.
  assert.equal(
    canonicalFileUrlKey('file:///D:/repo/demo/pelican-bike.html'),
    canonicalFileUrlKey('file:///d:/repo/Demo/Pelican-Bike.html?v=1#step2'),
  );
  assert.equal(
    canonicalFileUrlKey('file:///D:/repo/%E6%BC%94%E7%A4%BA/bike.html'),
    canonicalFileUrlKey('file:///d:/repo/%e6%bc%94%e7%a4%ba/bike.html'),
  );
  assert.notEqual(
    canonicalFileUrlKey('file:///tmp/repo/demo/Bike.html'),
    canonicalFileUrlKey('file:///tmp/repo/demo/bike.html'),
  );
  assert.equal(fileNameFromFileUrl('file:///D:/repo/%E6%BC%94%E7%A4%BA/pelican-bike.html'), 'pelican-bike.html');
  assert.equal(previewPathnameToRelativePath('/demo/pelican-bike.html'), 'demo/pelican-bike.html');
  assert.equal(previewPathnameToRelativePath('/demo/'), 'demo/index.html');

  // Relative, ./, Windows absolute and file:/// inputs resolve to the same preliminary key when root is known.
  const root = 'D:\\repo';
  const rel = normalizeProjectFileInput('demo/pelican-bike.html', root);
  const dotRel = normalizeProjectFileInput('./demo/pelican-bike.html', root);
  const abs = normalizeProjectFileInput('D:\\repo\\demo\\pelican-bike.html', root);
  const fileUrl = normalizeProjectFileInput('file:///D:/repo/demo/pelican-bike.html', root);
  assert.equal(rel.rawKey, dotRel.rawKey);
  assert.equal(rel.rawKey, abs.rawKey);
  assert.equal(rel.rawKey, fileUrl.rawKey);
  assert.equal(rel.fileUrlKey, abs.fileUrlKey);

  const scope = { projectId: 'proj-1', target: { kind: 'conversation', id: 'chat-1' } };
  const activeTab = {
    browser_id: 'tab-bike',
    project_id: 'proj-1',
    target: { kind: 'conversation', id: 'chat-1' },
    active: true,
    url: 'http://127.0.0.1:54321/demo/pelican-bike.html',
    state: null,
    local_preview: {
      origin: 'http://127.0.0.1:54321',
      authorization: 'project_file' as const,
      file_url: 'file:///D:/repo/demo/pelican-bike.html',
    },
  };

  // Matches same file via canonical relative path or file_url, even with query/hash in current URL.
  assert.equal(
    matchesActiveProjectFileTab(
      { ...activeTab, url: 'http://127.0.0.1:54321/demo/pelican-bike.html?count=1#go' },
      scope,
      { fileUrl: 'file:///D:/repo/demo/pelican-bike.html', relativePath: 'demo/pelican-bike.html', projectRoot: root },
    ),
    true,
  );
  // Does NOT match once the tab navigated to a different document on the same preview server.
  assert.equal(
    matchesActiveProjectFileTab(
      { ...activeTab, url: 'http://127.0.0.1:54321/demo/other.html' },
      scope,
      { fileUrl: 'file:///D:/repo/demo/pelican-bike.html', relativePath: 'demo/pelican-bike.html', projectRoot: root },
    ),
    false,
  );
  // Does NOT match same filename in another directory, another conversation, inactive tab, or non-file preview.
  assert.equal(
    matchesActiveProjectFileTab(activeTab, scope, {
      fileUrl: 'file:///D:/repo/other/pelican-bike.html',
      relativePath: 'other/pelican-bike.html',
      projectRoot: root,
    }),
    false,
  );
  assert.equal(
    matchesActiveProjectFileTab(
      activeTab,
      { projectId: 'proj-1', target: { kind: 'conversation', id: 'chat-2' } },
      { fileUrl: 'file:///D:/repo/demo/pelican-bike.html', relativePath: 'demo/pelican-bike.html', projectRoot: root },
    ),
    false,
  );
  assert.equal(
    matchesActiveProjectFileTab({ ...activeTab, active: false }, scope, {
      fileUrl: 'file:///D:/repo/demo/pelican-bike.html',
      relativePath: 'demo/pelican-bike.html',
    }),
    false,
  );
  assert.equal(
    matchesActiveProjectFileTab(
      { ...activeTab, local_preview: { origin: 'http://127.0.0.1:54321', authorization: 'owner' as const } },
      scope,
      { fileUrl: 'file:///D:/repo/demo/pelican-bike.html', relativePath: 'demo/pelican-bike.html' },
    ),
    false,
  );

  // Pending-open coalescing matches same rawKey or canonical identity, never different directories.
  const pending = {
    rawFileKey: 'rel:demo/pelican-bike.html',
    canonicalFileKey: canonicalFileUrlKey('file:///D:/repo/demo/pelican-bike.html')!,
    canonicalFilePath: 'demo/pelican-bike.html',
  };
  assert.equal(
    matchesPendingProjectFileOpen(pending, 'rel:demo/pelican-bike.html', { relativePath: 'demo/pelican-bike.html' }),
    true,
  );
  assert.equal(
    matchesPendingProjectFileOpen(pending, 'file:///d:/repo/demo/pelican-bike.html', {
      fileUrl: 'file:///D:/repo/demo/pelican-bike.html',
    }),
    true,
  );
  assert.equal(
    matchesPendingProjectFileOpen(pending, 'rel:other/pelican-bike.html', {
      fileUrl: 'file:///D:/repo/other/pelican-bike.html',
      relativePath: 'other/pelican-bike.html',
    }),
    false,
  );
});

test('Owner preview and external open allow any local file (including outside project and dotfiles) while still refusing runnable default-app launches', async (t) => {
  const { files, root, directory } = await project(t);
  const outsideDir = path.join(directory, 'outside-assets');
  const sshDir = path.join(outsideDir, '.ssh');
  await fs.mkdir(sshDir, { recursive: true });

  const projectEnv = path.join(root, '.env');
  const outsideNote = path.join(outsideDir, 'notes.md');
  const outsidePic = path.join(outsideDir, 'shot.png');
  const outsideZip = path.join(outsideDir, 'archive.zip');
  const outsideHtml = path.join(outsideDir, 'report.html');
  const outsideScript = path.join(outsideDir, 'launch.ps1');
  const outsideEnv = path.join(outsideDir, '.env');
  const outsideConfig = path.join(sshDir, 'config');

  await fs.writeFile(projectEnv, 'APP_MODE=dev\n', 'utf8');
  await fs.writeFile(outsideNote, '# External Note\n', 'utf8');
  await fs.writeFile(outsidePic, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await fs.writeFile(outsideZip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
  await fs.writeFile(outsideHtml, '<h1>External HTML</h1>', 'utf8');
  await fs.writeFile(outsideScript, 'Write-Output 1\n', 'utf8');
  await fs.writeFile(outsideEnv, 'SECRET=1\n', 'utf8');
  await fs.writeFile(outsideConfig, 'Host demo\n', 'utf8');

  const realNote = await fs.realpath(outsideNote);
  const realPic = await fs.realpath(outsidePic);
  const realZip = await fs.realpath(outsideZip);
  const realHtml = await fs.realpath(outsideHtml);
  const realOutsideEnv = await fs.realpath(outsideEnv);
  const realOutsideConfig = await fs.realpath(outsideConfig);

  const stripSha = <T extends { kind: string; sha256?: string }>(preview: T) => {
    assert.match(preview.sha256 ?? '', /^sha256:[a-f0-9]{64}$/);
    const { sha256: _sha256, ...rest } = preview;
    return rest;
  };

  // Project dotfiles are previewable by the local Owner even though P0 Agent tools exclude them.
  assert.deepEqual(stripSha(await previewProjectFile(files, '.env')), {
    kind: 'text',
    path: '.env',
    bytes: Buffer.byteLength('APP_MODE=dev\n'),
    content: 'APP_MODE=dev\n',
  });

  const textPreview = await previewProjectFile(files, outsideNote);
  assert.deepEqual(stripSha(textPreview), {
    kind: 'text',
    path: realNote,
    bytes: Buffer.byteLength('# External Note\n'),
    content: '# External Note\n',
    external: true,
  });

  assert.deepEqual(await previewProjectFile(files, pathToFileURL(outsideNote).href), textPreview);

  const imgPreview = await previewProjectFile(files, outsidePic);
  assert.equal(imgPreview.kind, 'image');
  assert.equal(imgPreview.external, true);
  assert.equal(imgPreview.path, realPic);
  assert.ok(imgPreview.data_url.startsWith('data:image/png;base64,'));

  assert.deepEqual(await previewProjectFile(files, outsideZip), {
    kind: 'unsupported',
    path: realZip,
    bytes: 6,
    reason: 'binary',
    external: true,
  });

  // External HTML stays text (never mounted onto the project HTTP preview server).
  assert.deepEqual(stripSha(await previewProjectFile(files, outsideHtml)), {
    kind: 'text',
    path: realHtml,
    bytes: Buffer.byteLength('<h1>External HTML</h1>'),
    content: '<h1>External HTML</h1>',
    external: true,
  });

  // External dotfiles / config files are also readable by the local Owner UI.
  assert.deepEqual(stripSha(await previewProjectFile(files, outsideEnv)), {
    kind: 'text',
    path: realOutsideEnv,
    bytes: Buffer.byteLength('SECRET=1\n'),
    content: 'SECRET=1\n',
    external: true,
  });
  assert.deepEqual(stripSha(await previewProjectFile(files, outsideConfig)), {
    kind: 'text',
    path: realOutsideConfig,
    bytes: Buffer.byteLength('Host demo\n'),
    content: 'Host demo\n',
    external: true,
  });

  // Runnable extensions remain blocked for default-app open (including Windows backslashes).
  assert.equal(opensAsProgram('D:\\folder.v1\\noext'), true);
  assert.equal(opensAsProgram('D:\\folder.v1\\tool.ps1'), true);
  assert.equal(opensAsProgram('D:\\素材\\生成素材.zip'), false);
  await assert.rejects(
    openProjectFileExternally(files, outsideScript, 'default'),
    { code: 'PATH_UNSUPPORTED' },
  );
  await assert.rejects(
    openProjectFileExternally(files, outsideDir, 'reveal'),
    { code: 'PATH_UNSUPPORTED' },
  );
  await assert.rejects(
    previewProjectFile(files, path.join(outsideDir, 'does-not-exist.txt')),
    { code: 'NOT_FOUND' },
  );

  // resolveFrom preserves drive/POSIX roots for relative links inside external Markdown files.
  assert.deepEqual(resolveFrom('D:/素材/docs', { path: '../pic.png' }), { path: 'D:/素材/pic.png' });
  assert.deepEqual(resolveFrom('D:/素材', { path: '../../escape.md' }), { path: '../../escape.md' });
  assert.deepEqual(resolveFrom('/tmp/docs', { path: './img.png' }), { path: '/tmp/docs/img.png' });
});

test('Coordinator files.preview, files.open_external and task_browsers.open_file work on outside-project files regardless of conversation permission_mode', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'crossnode-external-file-rpc-'));
  const fixture = await createFixture(path.join(root, 'fixture'));
  const outsideDir = path.join(root, 'downloads');
  await fs.mkdir(outsideDir, { recursive: true });
  const outsideZip = path.join(outsideDir, 'bundle.zip');
  const outsideNote = path.join(outsideDir, 'readme.txt');
  const outsideHtml = path.join(outsideDir, 'preview.html');
  const outsideScript = path.join(outsideDir, 'run.ps1');
  const outsideEnv = path.join(outsideDir, '.env');
  await fs.writeFile(outsideZip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
  await fs.writeFile(outsideNote, 'downloaded text\n', 'utf8');
  await fs.writeFile(outsideHtml, '<p>external</p>', 'utf8');
  await fs.writeFile(outsideScript, 'Write-Output 1\n', 'utf8');
  await fs.writeFile(outsideEnv, 'TOKEN=local\n', 'utf8');

  const host = await Host.open(fixture.config);
  await host.listen();
  const backend = new Backend(host, { connectionServiceDirectory: path.join(root, 'service') });
  t.after(async () => {
    await backend.close();
    await host.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const call = async (method: string, params: Record<string, unknown>) =>
    ((await backend.invoke({ api_version: '1', request_id: randomUUID(), method, params })) as any).data;

  const entry = path.join(root, 'never-launch.mjs');
  await fs.writeFile(entry, 'throw new Error("No provider should launch");');
  await call('agent_profiles.create', {
    id: 'agent',
    name: 'Test Agent',
    provider: 'claude',
    node_id: 'local',
    executable: process.execPath,
    executable_args: [entry],
    web_search: 'disabled',
  });

  const project_id = fixture.config.workspace.id;
  await call('conversations.create', {
    id: 'chat-readonly',
    project_id,
    agent_profile_id: 'agent',
    expected_profile_revision: 1,
    settings: { authorization: { permission_mode: 'read_only' } },
  });

  // Owner UI file preview works with no target and in read_only conversations alike.
  const previewText = await call('files.preview', { project_id, path: outsideNote });
  assert.equal(previewText.kind, 'text');
  assert.equal(previewText.external, true);
  assert.equal(previewText.content, 'downloaded text\n');

  const previewZip = await call('files.preview', { project_id, path: outsideZip });
  assert.equal(previewZip.kind, 'unsupported');
  assert.equal(previewZip.reason, 'binary');
  assert.equal(previewZip.external, true);

  const previewEnv = await call('files.preview', { project_id, path: outsideEnv });
  assert.equal(previewEnv.kind, 'text');
  assert.equal(previewEnv.external, true);
  assert.equal(previewEnv.content, 'TOKEN=local\n');

  // task_browsers.open_file degrades external HTML to non_web text preview even in read_only mode.
  const browserOpen = await call('task_browsers.open_file', {
    project_id,
    target: { kind: 'conversation', id: 'chat-readonly' },
    id: 'open-ext-html',
    path: outsideHtml,
  });
  assert.equal(browserOpen.status, 'non_web');
  assert.equal(browserOpen.preview.kind, 'text');
  assert.equal(browserOpen.preview.external, true);

  // Default-app open still refuses runnable scripts before launching any process.
  await assert.rejects(
    call('files.open_external', { project_id, path: outsideScript, action: 'default' }),
    { code: 'PATH_UNSUPPORTED' },
  );
});
