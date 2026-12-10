import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Wave 3 · M2 plan A: the human + AI co-editing document stage, image/video annotation and the
 * main-column <-> side-column swap that never remounts the conversation.
 *
 * The React surfaces are guarded by reading their source, which keeps this file free of JSX,
 * CSS and the DOM; the pure engine already has its own suite in document-stage-core.test.ts.
 */

const readSource = (relative: string) => fs.readFileSync(path.resolve(relative), 'utf8');

const stageSource = readSource('packages/workbench/src/ui-document-stage.tsx');
const mdSource = readSource('packages/workbench/src/ui-md-editor.tsx');
const cm6Source = readSource('packages/workbench/src/ui-cm6-editor.tsx');
const mediaSource = readSource('packages/workbench/src/ui-media-annotator.tsx');
const stageStyles = readSource('packages/workbench/src/styles-document-stage.css');
const browserSource = readSource('packages/workbench/src/ui-task-browser.tsx');
const browserStyles = readSource('packages/workbench/src/styles-task-browser.css');
const viewerSource = readSource('packages/workbench/src/ui-file-viewer.tsx');
const composerSource = readSource('packages/workbench/src/ui-conversation.tsx');
const detailSource = readSource('packages/workbench/src/sessions/ConversationDetail.tsx');

const has = (source: string, snippet: string) =>
  assert.ok(source.includes(snippet), 'expected source to contain: ' + snippet);
const lacks = (source: string, snippet: string) =>
  assert.ok(!source.includes(snippet), 'expected source not to contain: ' + snippet);

test('lazy chunks: no entry point statically imports Milkdown or CodeMirror', () => {
  has(stageSource, "import type { Cm6EditorProps } from './ui-cm6-editor.tsx';");
  has(stageSource, "import type { MdEditorBridge, MdEditorProps } from './ui-md-editor.tsx';");
  has(stageSource, "import type { MediaAnnotatorBridge, MediaAnnotatorProps } from './ui-media-annotator.tsx';");
  has(stageSource, "const loadMd = () => import('./ui-md-editor.tsx')");
  has(stageSource, "const loadCm6 = () => import('./ui-cm6-editor.tsx')");
  has(stageSource, "const loadMedia = () => import('./ui-media-annotator.tsx')");
  has(stageSource, 'const MdEditorView = lazyView<MdEditorProps>(loadMd);');
  has(stageSource, 'const Cm6EditorView = lazyView<Cm6EditorProps>(loadCm6);');
  has(stageSource, 'const MediaAnnotatorView = lazyView<MediaAnnotatorProps>(loadMedia);');
  has(browserSource, "const loadDocumentStage = () => import('./ui-document-stage.tsx')");
  for (const source of [stageSource, browserSource, viewerSource, composerSource, detailSource]) {
    lacks(source, "from '@milkdown");
    lacks(source, "from '@codemirror");
  }
});

test('a calm Graphite skeleton, never a spinner, covers every pending chunk', () => {
  has(stageSource, "<div className='doc-stage-skeleton' aria-hidden='true'>");
  has(stageSource, '<Suspense fallback={<StageSkeleton />}>');
  has(browserSource, '<div className="doc-stage-skeleton" aria-hidden="true">');
  has(stageStyles, '.doc-stage-skeleton {');
  has(stageStyles, '.doc-stage-skeleton-bar {');
  has(stageStyles, '@keyframes doc-stage-skeleton {');
  has(stageStyles, '@media (prefers-reduced-motion: reduce) {');
});

test('milkdown round trip: only a real user edit reaches the stage', () => {
  has(mdSource, 'const userIntentRef = useRef(false);');
  has(mdSource, 'ctx.get(listenerCtx).markdownUpdated((_ctx, markdown, prevMarkdown) => {');
  has(mdSource, 'if (!userIntentRef.current) return;');
  has(mdSource, 'if (markdown === prevMarkdown) return;');
  // Milkdown only sees the body: BOM, front matter, EOL and final newline are restored around it.
  has(mdSource, 'const full = joinMarkdownEnvelope(envelopeRef.current!, markdown);');
  has(mdSource, 'if (full === valueRef.current) return;');
  has(mdSource, 'onBeforeInputCapture={() => {');
  lacks(mdSource, 'onPointerDown');
  has(mdSource, 'ctx.set(defaultValueCtx, envelopeRef.current!.body);');
  // CodeMirror keeps CRLF files CRLF instead of joining lines with "\n".
  has(cm6Source, "EditorState.lineSeparator.of('\\r\\n')");
  // No resetKey: an external replacement remounts the editor instead of pushing Milkdown's
  // normalized Markdown back into the repository.
  lacks(mdSource, 'resetKey');
  has(stageSource, "key={'md-' + editorKey}");
  has(cm6Source, 'resetKey?: string | number;');
  has(cm6Source, "return <div className='doc-stage-cm' ref={hostRef} />;");
});

test('saving: nothing is written unless the draft really differs from disk', () => {
  has(stageSource, 'if (!options?.force && hasConflictMarkers(draft)) return false;');
  has(stageSource, 'if (!options?.force && !hasMeaningfulDocumentEdit(savedRef.current, draft)) return true;');
  has(stageSource, 'if (!hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)) return;');
  // A save reports its real outcome, waits for a write already in flight, and never marks typing
  // that happened during the write as saved.
  has(stageSource, 'async (options?: { expectedSha?: string | null; force?: boolean }): Promise<boolean> => {');
  has(stageSource, 'if (savingRef.current) return savingPromiseRef.current ? await savingPromiseRef.current : false;');
  has(stageSource, 'const stillDirty = draftRef.current !== draft;');
  // Closing the stage must not throw unsaved edits away.
  has(stageSource, 'if (!saved && hasMeaningfulDocumentEdit(savedRef.current, draftRef.current)) {');
  has(stageSource, "read('files.preview', previewParams, controller.signal).then(");
  has(stageSource, "'files.write',");
  has(stageSource, 'expected_sha256: options?.expectedSha !== undefined ? options.expectedSha : shaRef.current,');
  has(stageSource, "idempotency_key: newId('stage-write'),");
  has(stageSource, "t('保存文档', 'Save document'),");
  has(stageSource, "if (apiError.code === 'VERSION_CONFLICT') {");
  has(stageSource, "t('已保存 ✓', 'Saved ✓')");
  has(stageSource, "t('保存中…', 'Saving…')");
  has(stageSource, "t('冲突', 'Conflict')");
  has(stageSource, "t('未保存', 'Unsaved')");
});

test('conflict: a saffron banner offers diff, smart merge, AI version and keep mine', () => {
  has(stageSource, "<div className='doc-stage-banner' role='alert'>");
  has(stageSource, "t('AI 修改了此文件', 'AI changed this file')");
  has(stageSource, "t('查看差异', 'Show diff')");
  has(stageSource, "t('智能合并', 'Smart merge')");
  has(stageSource, "t('用 AI 版本', 'Use AI version')");
  has(stageSource, "t('保留我的', 'Keep mine')");
  has(stageSource, 'const merged = threeWayMerge(baseRef.current, draftRef.current, ai);');
  has(stageSource, 'void saveRef.current({ expectedSha: sha, force: true });');
  has(stageSource, "window.addEventListener('crossnode:conversation-changes-changed', handler);");
  has(stageStyles, 'border-left: 3px solid var(--saffron);');
  // Esc must never dismiss the stage: only the fixed Done button closes it.
  lacks(stageSource, 'Escape');
});

test('annotation: a normalized 0-1 overlay, video frames, and a PNG for the next turn', () => {
  has(mediaSource, 'x: clampUnit((event.clientX - rect.left) / rect.width),');
  has(mediaSource, 'y: clampUnit((event.clientY - rect.top) / rect.height),');
  has(mediaSource, "preserveAspectRatio='none'");
  has(mediaSource, "className='doc-stage-pin'");
  has(mediaSource, 'video.pause();');
  has(mediaSource, "const dataUrl = canvas.toDataURL('image/png');");
  has(mediaSource, 'frameCacheRef.current.set(frameBucket(capturedAt), dataUrl);');
  has(mediaSource, 'video.currentTime = seconds;');
  has(mediaSource, '{formatTimecode(item.timeSeconds)}');
  has(mediaSource, 'const initial = loadStageAnnotationDraft(conversationId, filePath);');
  has(mediaSource, 'saveStageAnnotationDraft(conversationId, filePath, next);');
  has(mediaSource, 'const blob = await renderAnnotatedMediaToBlob(source, frameAnnotations);');
  has(stageSource, 'await mediaBridge.current?.attachIfPending();');
  has(mediaSource, "const file = new File([blob], stem + stamp + '-annotated.png', { type: 'image/png' });");
  has(mediaSource, 'dispatchStageHandoff({');
  has(stageStyles, '.doc-stage-pin {');
  has(stageStyles, 'width: 18px;');
});

test('main column <-> side column swap never remounts the conversation', () => {
  has(browserSource, '<div className="task-browser-layout"');
  has(browserSource, "data-stage-open={stageActive ? 'true' : undefined}");
  has(browserSource, '{open && !stageActive ? <>');
  has(browserSource, '{stageActive&&stageFile?(');
  has(browserSource, '<div className="task-browser-stage">');
  has(browserSource, 'onClose={()=>setStageFile(null)}');
  has(browserSource, 'const STAGE_MIN_WIDTH = 1100;');
  has(browserSource, "tr('窗口宽度需 ≥ 1100px','The window must be at least 1100px wide')");
  has(browserStyles, ".task-browser-layout[data-stage-open='true'] .task-browser-stage {");
  has(browserStyles, ".task-browser-layout[data-stage-open='true'] .task-browser-chat {");
  has(browserStyles, 'order: 1;');
  has(browserStyles, 'flex: 0 0 var(--stage-chat-width, 380px);');
  has(browserStyles, 'transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);');
  // The conversation keeps its React slot: the stage is appended after the dock, never before it.
  assert.ok(
    browserSource.indexOf('{children}') < browserSource.indexOf('{stageActive&&stageFile?('),
    'the stage must stay after the conversation children',
  );
});

test('overview P1: the context jump opens the sidebar before it replays', () => {
  has(browserSource, "window.addEventListener('crossnode:open-overview-context', handler);");
  has(browserSource, "window.dispatchEvent(new CustomEvent('crossnode:open-overview-context', { detail }));");
  has(browserSource, 'replaying = true;');
});

test('file pane offers the stage entry and says why it is unavailable', () => {
  has(viewerSource, 'onOpenStage?: (ref: FileRef) => void;');
  has(viewerSource, 'stageHint?: string | null;');
  has(viewerSource, 'const stageKind = preview ? classifyStageFile(path, preview.kind) : null;');
  has(viewerSource, 'const stageAnnotates = stageKind !== null && isAnnotatableStageKind(stageKind);');
  has(viewerSource, '<Tip label={stageHint ?? stageEntry.tip}>');
  has(viewerSource, 'disabled={!onOpenStage}');
  has(viewerSource, 'onClick={() => onOpenStage?.(fileRef)}');
  has(viewerSource, "t('批注舞台', 'Annotate in stage')");
  has(viewerSource, "t('共编舞台', 'Co-edit in stage')");
});

test('composer takes the stage handoff, clears the draft after a send, names the open file', () => {
  has(composerSource, "import { STAGE_HANDOFF_EVENT, type StageHandoffPayload } from './lib-document-stage.ts';");
  has(composerSource, 'window.addEventListener(STAGE_HANDOFF_EVENT, onStageHandoff);');
  has(composerSource, 'if (!payload || payload.conversationId !== stageConversationId) return;');
  has(composerSource, 'if (attachmentProjectId) attachments.add([payload.attachmentFile]);');
  has(composerSource, 'sent = await onSend(outboundWithHint, submittedAttachmentIds, submittedMentions, submittedAttachmentRecords, deliveryMode);');
  has(composerSource, "tr('用户正在编辑 ' + editingFileHint, 'The user is editing ' + editingFileHint)");
  // Both send paths (normal turn and native slash command) clear the annotation draft.
  assert.equal(composerSource.split('onSent?.();').length - 1, 2);
});

test('conversation detail wires the stage to the composer and hides the call panel', () => {
  has(detailSource, "import { clearStageAnnotationDraft, useDocumentStageState } from '../lib-document-stage.ts';");
  has(detailSource, 'const documentStage = useDocumentStageState();');
  has(detailSource, 'const stageOpenHere = documentStage.open && documentStage.conversationId === c.id;');
  has(detailSource, 'stageConversationId={editing ? undefined : c.id}');
  has(detailSource, 'onSent={editing ? undefined : () => clearStageAnnotationDraft(c.id)}');
  has(detailSource, 'editingFileHint={stageOpenHere && !editing ? documentStage.filePath : null}');
  has(detailSource, '{panelMember && !stageOpenHere ? (');
  has(detailSource, 'reserveExtra: panelMember && panelDocked && !stageOpenHere ? CALL_PANEL_WIDTH : 0,');
});
